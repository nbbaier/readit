import { Readability } from "@mozilla/readability";
import { Hono } from "hono";
import { html, raw } from "hono/html";
import { parseHTML } from "linkedom";

import type { CloudflareEnv } from "./env";

type Bindings = CloudflareEnv & {
  ASSETS: Fetcher;
};

const app = new Hono<{ Bindings: Bindings }>();

// Readability's running time grows roughly with the cube of nesting depth, so
// a small hostile page can burn seconds of CPU. Real articles stay far below
// these limits.
const MAX_HTML_LENGTH = 5_000_000;
const MAX_DEPTH = 256;
const MAX_ELEMENTS = 50_000;
const USER_AGENT =
  "Mozilla/5.0 (compatible; ReadIt/1.0; +https://github.com/nbbaier/readit)";

// Readability does not strip event handlers or javascript: URLs, so the
// article page sanitizes the extracted HTML and still sends this policy.
const ARTICLE_CSP = [
  "default-src 'none'",
  "img-src * data:",
  "media-src *",
  "frame-src https:",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const ALLOWED_TAGS = new Set([
  "a",
  "abbr",
  "article",
  "aside",
  "b",
  "blockquote",
  "br",
  "caption",
  "cite",
  "code",
  "col",
  "colgroup",
  "dd",
  "div",
  "dl",
  "dt",
  "em",
  "figcaption",
  "figure",
  "footer",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "header",
  "hr",
  "i",
  "iframe",
  "img",
  "kbd",
  "li",
  "main",
  "mark",
  "ol",
  "p",
  "pre",
  "q",
  "s",
  "samp",
  "section",
  "small",
  "span",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
  "var",
]);

const ALLOWED_ATTRS = new Set([
  "allowfullscreen",
  "alt",
  "class",
  "colspan",
  "height",
  "href",
  "id",
  "name",
  "rowspan",
  "src",
  "title",
  "width",
]);

const FORBIDDEN_TAGS = new Set([
  "base",
  "embed",
  "form",
  "link",
  "meta",
  "object",
  "script",
  "style",
]);

// The worker's types have no DOM, so describe the part of it we walk.
interface TreeNode {
  firstElementChild: TreeNode | null;
  nextElementSibling: TreeNode | null;
  parentElement: TreeNode | null;
}

interface SanitizeElement {
  childNodes: Iterable<unknown>;
  getAttribute: (name: string) => string | null;
  getAttributeNames: () => string[];
  remove: () => void;
  removeAttribute: (name: string) => void;
  replaceWith: (...nodes: unknown[]) => void;
  tagName: string;
}

const isSafeUrl = (value: string, kind: "href" | "src") => {
  const trimmed = value.trim();
  if (trimmed.startsWith("#")) {
    return true;
  }
  try {
    const parsed = new URL(trimmed, "https://example.invalid");
    if (kind === "href") {
      return (
        parsed.protocol === "http:" ||
        parsed.protocol === "https:" ||
        parsed.protocol === "mailto:"
      );
    }
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const sanitizeArticleHtml = (dirty: string) => {
  const { document } = parseHTML("<!doctype html><html><body></body></html>");
  document.body.innerHTML = dirty;

  for (const node of document.body.querySelectorAll("*")) {
    const element = node as SanitizeElement;
    const tag = element.tagName.toLowerCase();
    if (FORBIDDEN_TAGS.has(tag)) {
      element.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      element.replaceWith(...element.childNodes);
      continue;
    }
    for (const name of element.getAttributeNames()) {
      const attr = name.toLowerCase();
      if (attr.startsWith("on") || !ALLOWED_ATTRS.has(attr)) {
        element.removeAttribute(name);
        continue;
      }
      const value = element.getAttribute(name) ?? "";
      if (attr === "href" && !isSafeUrl(value, "href")) {
        element.removeAttribute(name);
      }
      if (attr === "src" && !isSafeUrl(value, "src")) {
        element.removeAttribute(name);
      }
    }
    if (tag === "iframe") {
      const src = element.getAttribute("src") ?? "";
      if (!src.startsWith("https://")) {
        element.remove();
      }
    }
  }

  return document.body.innerHTML;
};

const assertParseable = (root: TreeNode | null) => {
  let node = root;
  let depth = 1;
  let count = 0;
  while (node) {
    count += 1;
    if (depth > MAX_DEPTH || count > MAX_ELEMENTS) {
      throw new Error("Page is too complex to parse");
    }
    if (node.firstElementChild) {
      node = node.firstElementChild;
      depth += 1;
      continue;
    }
    while (node && !node.nextElementSibling) {
      node = node.parentElement;
      depth -= 1;
    }
    node = node?.nextElementSibling ?? null;
  }
};

const readBoundedText = async (response: Response) => {
  const contentLength = response.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > MAX_HTML_LENGTH) {
      throw new Error("Page is too large to parse");
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (text.length > MAX_HTML_LENGTH) {
      throw new Error("Page is too large to parse");
    }
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();

  const readNext = async (
    received: number,
    source: string
  ): Promise<string> => {
    const { done, value } = await reader.read();
    if (done) {
      const text = source + decoder.decode();
      if (text.length > MAX_HTML_LENGTH) {
        throw new Error("Page is too large to parse");
      }
      return text;
    }
    const nextReceived = received + value.byteLength;
    if (nextReceived > MAX_HTML_LENGTH) {
      await reader.cancel();
      throw new Error("Page is too large to parse");
    }
    return readNext(
      nextReceived,
      source + decoder.decode(value, { stream: true })
    );
  };

  return readNext(0, "");
};

const parseUrl = async (url: string) => {
  let targetUrl = url;
  if (!targetUrl.startsWith("http://") && !targetUrl.startsWith("https://")) {
    targetUrl = `https://${targetUrl}`;
  }

  try {
    const parsedUrl = new URL(targetUrl);
    targetUrl = parsedUrl.href;
  } catch {
    return null;
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10_000);

  let source: string;
  try {
    const response = await fetch(targetUrl, {
      headers: {
        "User-Agent": USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(
        `Failed to fetch URL: ${response.status} ${response.statusText}`
      );
    }
    source = await readBoundedText(response);
  } catch (fetchError: unknown) {
    if (fetchError instanceof Error && fetchError.name === "AbortError") {
      throw new Error("Request timeout: The website took too long to respond", {
        cause: fetchError,
      });
    }
    throw fetchError;
  } finally {
    clearTimeout(timeoutId);
  }

  const { document } = parseHTML(source);
  assertParseable(document.documentElement);

  // Readability extracts the article but is not a sanitizer. Callers must
  // treat title, byline and content as untrusted.
  const reader = new Readability(document);
  const article = reader.parse();
  if (!article) {
    return null;
  }

  return {
    ...article,
    content: sanitizeArticleHtml(article.content ?? ""),
  };
};

app.get("/api/read", async (c) => {
  const url = c.req.query("url");
  if (!url) {
    return c.json({ error: "Missing url parameter" }, 400);
  }

  try {
    const article = await parseUrl(url);
    if (!article) {
      return c.json({ error: "Failed to parse article" }, 422);
    }

    c.header("Cache-Control", "public, max-age=3600, s-maxage=3600");
    return c.json(article);
  } catch (error) {
    if (error instanceof Error) {
      return c.json({ error: error.message }, 500);
    }
    return c.json({ error: "Unknown error" }, 500);
  }
});

app.get("/*", async (c) => {
  const path = c.req.path.slice(1);

  const isStaticFile =
    /\.(?<extension>png|jpg|jpeg|gif|svg|ico|js|css|json|map|txt)$/iu.test(
      path
    );
  const looksLikeUrl =
    path.startsWith("http") || /^[a-zA-Z0-9-]+\.[a-z]{2,}/u.test(path);

  if (
    path.length > 0 &&
    !path.startsWith("api/") &&
    !isStaticFile &&
    looksLikeUrl
  ) {
    try {
      const article = await parseUrl(path);
      if (!article) {
        return c.text("Failed to parse content from URL", 422);
      }

      const page = html`
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta charset="utf-8" />
            <meta
              name="viewport"
              content="width=device-width, initial-scale=1"
            />
            <title>${article.title} - ReadIt</title>
            <style>
              body {
                font-family:
                  -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto,
                  Helvetica, Arial, sans-serif;
                line-height: 1.6;
                max-width: 700px;
                margin: 0 auto;
                padding: 40px 20px;
                color: #333;
                background: #fff;
              }
              h1 {
                margin-top: 0;
                line-height: 1.2;
              }
              a {
                color: #0066cc;
                text-decoration: none;
              }
              a:hover {
                text-decoration: underline;
              }
              pre {
                background: #f4f4f4;
                padding: 15px;
                overflow-x: auto;
                border-radius: 4px;
              }
              img {
                max-width: 100%;
                height: auto;
                border-radius: 4px;
              }
              blockquote {
                border-left: 4px solid #ddd;
                margin: 0;
                padding-left: 20px;
                color: #666;
              }
              .byline {
                color: #666;
                margin-bottom: 30px;
                font-style: italic;
              }
              .content {
                font-size: 18px;
              }

              @media (prefers-color-scheme: dark) {
                body {
                  background-color: #111;
                  color: #e1e1e1;
                }
                a {
                  color: #6b9cff;
                }
                pre {
                  background: #222;
                  color: #e1e1e1;
                }
                blockquote {
                  border-color: #444;
                  color: #aaa;
                }
                .byline {
                  color: #aaa;
                }
              }
            </style>
          </head>
          <body>
            <header>
              <h1>${article.title}</h1>
              ${article.byline ? html`<div class="byline">By ${article.byline}</div>` : ""}
            </header>
            <main class="content">${raw(article.content ?? "")}</main>
          </body>
        </html>
      `;
      c.header("Cache-Control", "public, max-age=3600, s-maxage=3600");
      c.header("Content-Security-Policy", ARTICLE_CSP);
      return c.html(page);
    } catch (error) {
      if (error instanceof Error) {
        return c.text(`Error fetching ${path}: ${error.message}`, 500);
      }
      return c.text(`Error fetching ${path}: Unknown error`, 500);
    }
  }

  return c.env.ASSETS.fetch(c.req.raw);
});

export default app;
