import { useEffect, useRef, useState } from "react";
import { libraryUrl, readJson, sendJson } from "./ui.jsx";

const settingsUrl = `${libraryUrl}/ocr`;

export function useRecognition(refreshLibrary) {
  const [status, setStatus] = useState(null);
  const [connectionError, setConnectionError] = useState("");
  const [requests, setRequests] = useState({});
  const starting = useRef(new Set());
  const revision = useRef(null);
  const mutation = useRef(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer;
    async function poll() {
      const current = mutation.current;
      try {
        const next = await readJson(settingsUrl, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (mutation.current === current) setStatus(next);
        if (revision.current !== null && revision.current !== next.revision) refreshLibrary();
        revision.current = next.revision;
        setConnectionError("");
      } catch (error) {
        if (!controller.signal.aborted) setConnectionError(error.message);
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(poll, 1200);
      }
    }
    poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [refreshLibrary]);

  async function update(request) {
    const next = await request;
    mutation.current += 1;
    setStatus(next);
  }

  async function start(id) {
    if (starting.current.has(id)) return;
    starting.current.add(id);
    setRequests((current) => ({ ...current, [id]: { pending: true } }));
    try {
      await update(readJson(`${libraryUrl}/${encodeURIComponent(id)}/ocr`, { method: "POST" }));
      setRequests(({ [id]: finished, ...current }) => current);
    } catch (error) {
      setRequests((current) => ({ ...current, [id]: { error: error.message } }));
    } finally {
      starting.current.delete(id);
    }
  }

  return {
    status,
    connectionError,
    configure: (automatic) => update(sendJson(settingsUrl, "PUT", { automatic })),
    start,
    forDocument: (id) => ({
      active: status?.active_id === id,
      queued: status?.queued_ids.includes(id),
      pending: requests[id]?.pending,
      error: requests[id]?.error || status?.errors[id],
    }),
  };
}
