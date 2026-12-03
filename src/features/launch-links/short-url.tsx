"use client";

import React, { useEffect, useRef, useState } from "react";

export function AppShortUrl({ appName, url }: { appName: string; url: string }) {
  const [displayUrl, setDisplayUrl] = useState(url);
  const [feedback, setFeedback] = useState("");
  const link = useRef<HTMLAnchorElement>(null);

  useEffect(() => {
    setDisplayUrl(new URL(url, window.location.origin).href);
    setFeedback("");
  }, [url]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(displayUrl);
      setFeedback("URL copied.");
    } catch {
      const selection = window.getSelection();
      if (link.current && selection) {
        link.current.focus();
        const range = document.createRange();
        range.selectNodeContents(link.current);
        selection.removeAllRanges();
        selection.addRange(range);
        setFeedback("The URL is selected. Copy it using your device’s Copy command.");
      } else {
        setFeedback("Couldn’t copy. Select and copy the URL above.");
      }
    }
  }

  return (
    <div className="my-app-row__short-url">
      <div className="my-app-row__short-url-value">
        <span>Short URL: </span>
        <a ref={link} className="my-app-row__url" href={displayUrl} title={displayUrl}
          aria-label={`Short URL for ${appName}`} target="_blank" rel="noreferrer">
          {displayUrl}
        </a>
      </div>
      <button type="button" className="btn btn--ghost btn--sm" aria-label={`Copy short URL for ${appName}`} onClick={copy}>
        Copy URL
      </button>
      <span role="status" aria-live="polite" className="my-app-row__short-url-feedback">{feedback}</span>
    </div>
  );
}
