import { afterEach, expect, spyOn, test } from "bun:test";

import app from "../worker/index";

const paragraph =
  "<p>Some long paragraph, with commas, and enough text to count as body.</p>";
const fetchMock = spyOn(globalThis, "fetch");

const mockPage = (body: string, head = "") => {
  fetchMock.mockImplementation((() =>
    Promise.resolve(
      new Response(`<html><head>${head}</head><body>${body}</body></html>`)
    )) as unknown as typeof fetch);
};

afterEach(() => fetchMock.mockReset());

test("returns the article as JSON", async () => {
  mockPage(
    `<article>${paragraph.repeat(12)}</article>`,
    "<title>Tea &amp; cake</title>"
  );
  const res = await app.request("/api/read?url=example.com/a");
  expect(res.status).toBe(200);
  const article = (await res.json()) as { title: string; content: string };
  expect(article.title).toBe("Tea & cake");
  expect(article.content).toContain("Some long paragraph");
});

test("escapes title and byline and blocks scripts on the article page", async () => {
  mockPage(
    `<article>${paragraph.repeat(12)}</article>`,
    `<title>&lt;script&gt;alert(1)&lt;/script&gt;</title>
		<meta name="author" content="&lt;img src=x onerror=alert(2)&gt;">`
  );
  const res = await app.request("/example.com/a");
  const page = await res.text();
  expect(res.status).toBe(200);
  expect(page).toContain("&lt;script&gt;alert(1)");
  expect(page).toContain("&lt;img src=x");
  expect(page).not.toContain("<script");
  expect(page).not.toContain("<img");
  expect(page).toContain("<p>Some long paragraph");
  const csp = res.headers.get("content-security-policy");
  expect(csp).toContain("default-src 'none'");
  expect(csp).not.toContain("script-src");
});

test.each([
  ["deeply nested", "<div>".repeat(3000)],
  ["very wide", "<i></i>".repeat(60_000)],
])("rejects %s pages quickly", async (_name, body) => {
  mockPage(body);
  const start = performance.now();
  const res = await app.request("/api/read?url=example.com/a");
  expect(res.status).toBe(500);
  expect(await res.json()).toEqual({ error: "Page is too complex to parse" });
  expect(performance.now() - start).toBeLessThan(2000);
});

test("rejects oversized pages", async () => {
  mockPage("x".repeat(5_000_001));
  const res = await app.request("/api/read?url=example.com/a");
  expect(await res.json()).toEqual({ error: "Page is too large to parse" });
});
