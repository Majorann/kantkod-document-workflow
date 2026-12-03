import React from "react";

export function ChatIcon({ kind = "message" }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === "menu" ? <path d="M4 6h16M4 12h16M4 18h16" /> : (
        <>
          <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V6a2 2 0 0 1 2-2Z" />
          {kind === "new" && <path d="M8.5 11h7M12 7.5v7" />}
        </>
      )}
    </svg>
  );
}

export function ChatCount({ count }) {
  return (
    <span className="document-chat-count" title={`Сообщений: ${count}`}>
      <ChatIcon />
      <span aria-label={`Сообщений: ${count}`}>{count}</span>
    </span>
  );
}
