import DOMPurify from "dompurify";
import { useState } from "react";
import type { FormEvent } from "react";

import "./App.css";

interface Article {
  title: string;
  byline: string;
  content: string;
  textContent: string;
  excerpt: string;
}

const statusErrorMessage = (status: number) => {
  if (status === 400) {
    return "Invalid URL provided";
  }
  if (status === 422) {
    return "Unable to parse article content from this URL";
  }
  if (status === 500) {
    return "Server error while fetching the article";
  }
  return `Failed to fetch article (Error ${status})`;
};

const readErrorMessage = async (res: Response) => {
  try {
    const errData = await res.json();
    return errData.error || "Failed to fetch article";
  } catch {
    return statusErrorMessage(res.status);
  }
};

const App = () => {
  const [url, setUrl] = useState("");
  const [article, setArticle] = useState<Article | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!url) {
      return;
    }

    setLoading(true);
    setError(null);
    setArticle(null);

    let targetUrl = url.trim();
    if (!targetUrl.startsWith("http")) {
      targetUrl = `https://${targetUrl}`;
    }

    try {
      const res = await fetch(`/api/read?url=${encodeURIComponent(targetUrl)}`);

      if (!res.ok) {
        setError(await readErrorMessage(res));
        setLoading(false);
        return;
      }

      const data = await res.json();
      setArticle(data);
      setLoading(false);
    } catch (error_: unknown) {
      if (error_ instanceof Error) {
        if (error_.name === "TypeError" && error_.message.includes("fetch")) {
          setError("Network error: Unable to connect to the server");
        } else {
          setError(error_.message);
        }
      } else {
        setError("An unexpected error occurred");
      }
      setLoading(false);
    }
  };

  if (article) {
    return (
      <div className="reader-view">
        <button
          type="button"
          className="back-button"
          onClick={() => setArticle(null)}
        >
          ← Read another
        </button>
        <header>
          <h1>{article.title}</h1>
          {article.byline && <div className="byline">By {article.byline}</div>}
        </header>
        <div
          className="article-content"
          // Readability is not a sanitizer. Iframes stay allowed because it
          // keeps video embeds.
          dangerouslySetInnerHTML={{
            __html: DOMPurify.sanitize(article.content, {
              ADD_TAGS: ["iframe"],
              ADD_ATTR: ["allowfullscreen"],
            }),
          }}
        />
      </div>
    );
  }

  return (
    <div className="container">
      <h1>ReadIt</h1>
      <p>Enter a URL to view it in distraction-free reader mode.</p>

      <form onSubmit={handleSubmit}>
        <input
          type="text"
          placeholder="example.com/article"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          required
        />
        <button type="submit" disabled={loading}>
          {loading ? "Loading..." : "Read"}
        </button>
      </form>

      {error && <div className="error">{error}</div>}
    </div>
  );
};

export default App;
