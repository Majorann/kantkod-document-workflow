import React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

const plugins = [remarkGfm];
const textOnly = {
  a: ({ children }) => children,
  img: ({ alt }) => alt || null,
};
const versionedSource = /^\/api\/v1\/scenarios\/documents\/[a-zA-Z0-9_-]+\/original\?version=[a-f0-9]{64}(?:#page=[1-9]\d*)?$/;

export function mountMarkdown(node, text, sourceUrls = []) {
  const allowed = new Set(sourceUrls.filter((url) => versionedSource.test(url)));
  const components = allowed.size ? {
    ...textOnly,
    a: ({ children, href }) => allowed.has(href)
      ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
      : children,
  } : textOnly;
  const root = createRoot(node);
  flushSync(() => {
    root.render(<ReactMarkdown remarkPlugins={plugins} components={components} skipHtml>{text}</ReactMarkdown>);
  });
  return () => root.unmount();
}
