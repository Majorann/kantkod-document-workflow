import { useEffect, useRef, useState } from "react";

const storagePrefix = "kantkod.document-chats.v1.";
const caseScopePrefix = "@case/";
export const emptyThreads = [];
export const searchChatScope = "@library-search";
export const caseChatScope = (caseId) => `${caseScopePrefix}${caseId}`;

export function threadTitle(thread) {
  const first = thread.turns[0];
  return first?.question || first?.files?.[0] || "Поиск по библиотеке";
}

function readThreads(value) {
  const threads = JSON.parse(value);
  return Array.isArray(threads) ? threads : emptyThreads;
}

function readHistory() {
  try {
    return new Map(Object.keys(localStorage)
      .filter((key) => key.startsWith(storagePrefix))
      .map((key) => {
        try {
          return [key.slice(storagePrefix.length), readThreads(localStorage.getItem(key))];
        } catch {
          return [key.slice(storagePrefix.length), emptyThreads];
        }
      }));
  } catch {
    return new Map();
  }
}

export function countMessages(turns) {
  return turns.reduce((count, turn) => count + (turn.reply ? 2 : 1), 0);
}

export function useChatHistory() {
  const [history, setHistory] = useState(readHistory);
  const [pendingTurns, setPendingTurns] = useState(() => new Set());
  const [unsaved, setUnsaved] = useState(() => new Set());
  const snapshot = useRef(history);
  const unsavedDocuments = useRef(unsaved);

  function publish(documentId, threads) {
    snapshot.current = new Map(snapshot.current).set(documentId, threads);
    setHistory(snapshot.current);
  }

  useEffect(() => {
    function sync(event) {
      if (event.storageArea !== localStorage || !event.key?.startsWith(storagePrefix)) return;
      const documentId = event.key.slice(storagePrefix.length);
      if (unsavedDocuments.current.has(documentId)) return;
      try {
        publish(documentId, readThreads(localStorage.getItem(event.key)));
      } catch {
        // Keep the open conversation if storage is unavailable.
      }
    }

    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, []);

  function updateTurn(documentId, threadId, turn) {
    const key = storagePrefix + documentId;
    let threads = snapshot.current.get(documentId) ?? emptyThreads;
    if (!unsavedDocuments.current.has(documentId)) {
      try {
        const saved = localStorage.getItem(key);
        if (saved !== null) threads = readThreads(saved);
      } catch {
        // Use the copy held by this tab.
      }
    }

    const thread = threads.find((item) => item.id === threadId);
    const turns = thread?.turns ?? [];
    const nextTurns = turns.some((item) => item.id === turn.id)
      ? turns.map((item) => item.id === turn.id ? turn : item)
      : [...turns, turn];
    const next = thread
      ? threads.map((item) => item.id === threadId ? { ...item, turns: nextTurns } : item)
      : [{ id: threadId, turns: nextTurns,
        ...(documentId.startsWith(caseScopePrefix) ? { createdAt: new Date().toISOString() } : {}),
      }, ...threads];
    try {
      localStorage.setItem(key, JSON.stringify(next));
      if (unsavedDocuments.current.has(documentId)) {
        const recovered = new Set(unsavedDocuments.current);
        recovered.delete(documentId);
        unsavedDocuments.current = recovered;
        setUnsaved(recovered);
      }
    } catch {
      unsavedDocuments.current = new Set(unsavedDocuments.current).add(documentId);
      setUnsaved(unsavedDocuments.current);
    }
    publish(documentId, next);
  }

  function markPending(turnId, pending) {
    setPendingTurns((current) => {
      const next = new Set(current);
      if (pending) next.add(turnId);
      else next.delete(turnId);
      return next;
    });
  }

  const counts = new Map([...history].map(([documentId, threads]) => [
    documentId,
    threads.reduce((count, thread) => count + countMessages(thread.turns), 0),
  ]));
  return { history, counts, pendingTurns, unsaved, updateTurn, markPending };
}
