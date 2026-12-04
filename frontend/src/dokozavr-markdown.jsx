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

export function mountMarkdown(node, text) {
  const root = createRoot(node);
  flushSync(() => {
    root.render(<ReactMarkdown remarkPlugins={plugins} components={textOnly} skipHtml>{text}</ReactMarkdown>);
  });
  return () => root.unmount();
}
