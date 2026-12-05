import { libraryUrl, readJson, sendJson } from "./http.js";

const api = "/api/v1/scenarios";
const finalStates = new Set(["completed", "failed", "cancelled"]);
export const isFinalRun = ({ state }) => finalStates.has(state);

export { searchLibrary } from "./http.js";

export const sendChat = (messages) => sendJson(api + "/chat", "POST", { messages, approved: true });

export async function downloadChatDraft(text) {
  const response = await fetch('/api/v1/templates/draft/docx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  if (!response.ok) throw new Error('Не удалось скачать DOCX.');
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement('a');
  link.href = url;
  link.download = 'Черновик.docx';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
export const generateChatTitle = (text) => sendJson(api + "/chat/title", "POST", { text, approved: true });
export const loadCatalog = () => readJson(`${api}/catalog`);
export const routeScenario = (query, formats, approved = false) => sendJson(
  `${api}/route`, "POST", { query, formats, approved },
);
export const loadCustom = () => readJson(api + "/custom");
export const saveScenario = (draft) => sendJson(api + "/custom", "POST", draft);
export const updateScenario = (id, draft) => sendJson(`${api}/custom/${encodeURIComponent(id)}`, "PUT", draft);
export const loadRecognition = (signal) => readJson(libraryUrl + "/ocr", { signal });
export const loadLibrary = () => readJson(libraryUrl);
export const loadPdfCoverage = (id) => readJson(`${libraryUrl}/${encodeURIComponent(id)}/completeness`);
export const getDocument = (id) => readJson(`${api}/documents/${encodeURIComponent(id)}`);
export function attachmentUrl({ original_url, id }) {
  return original_url || (id ? `${api}/documents/${encodeURIComponent(id)}/original` : "");
}
export const recognizeImageWithDeepSeek = ({ id, version }) => sendJson(
  `${api}/documents/${encodeURIComponent(id)}/image-ocr`, "POST", { version, approved: true },
);
export const queueRecognition = (id) => readJson(`${libraryUrl}/${encodeURIComponent(id)}/ocr`, { method: "POST" });
export const upload = (file) => readJson(`${api}/documents?filename=${encodeURIComponent(file.name)}`, {
  method: "POST",
  body: file,
});

export async function freshDocuments(ids, signal) {
  if (!ids.length) return [];
  return sendJson(`${api}/attachments`, "POST", { document_ids: ids }, signal);
}

export async function waitForRecognition(ids, onWait, signal) {
  if (!ids.length) return;
  while (true) {
    signal.throwIfAborted();
    const status = await loadRecognition(signal);
    if (!ids.some((id) => id === status.active_id || status.queued_ids.includes(id))) return;
    onWait(status);
    await new Promise((resolve) => setTimeout(resolve, 1200));
  }
}

export const startScenario = (body) => sendJson(`${api}/runs`, "POST", body);
export const getScenarioRun = (id) => readJson(`${api}/runs/${encodeURIComponent(id)}`);

export async function runScenario(body, onProgress) {
  let run = await startScenario(body);
  while (!isFinalRun(run)) {
    onProgress(run.progress, run);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    run = await getScenarioRun(run.id);
  }
  if (!run.result) {
    throw new Error("Сценарий не вернул результат. Нужна ручная сверка.");
  }
  return run;
}
