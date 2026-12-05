import { libraryUrl, readJson, sendJson } from "./http.js";

const api = "/api/v1/scenarios";
const finalStates = new Set(["completed", "failed", "cancelled"]);

export { searchLibrary } from "./http.js";

export const sendChat = (messages) => sendJson(api + "/chat", "POST", { messages, approved: true });
export const loadCatalog = () => readJson(`${api}/catalog`);
export const loadCustom = () => readJson(api + "/custom");
export const saveScenario = (draft) => sendJson(api + "/custom", "POST", draft);
export const updateScenario = (id, draft) => sendJson(`${api}/custom/${encodeURIComponent(id)}`, "PUT", draft);
export const loadRecognition = (signal) => readJson(libraryUrl + "/ocr", { signal });
export const loadLibrary = () => readJson(libraryUrl);
export const getDocument = (id) => readJson(`${api}/documents/${encodeURIComponent(id)}`);
export const recognizeImageWithDeepSeek = ({ id, version }) => sendJson(
  `${api}/documents/${encodeURIComponent(id)}/image-ocr`, "POST", { version, approved: true },
);
export const queueRecognition = (id) => readJson(`${libraryUrl}/${encodeURIComponent(id)}/ocr`, { method: "POST" });
export const upload = (file) => readJson(`${api}/documents?filename=${encodeURIComponent(file.name)}`, {
  method: "POST",
  body: file,
});

export async function freshDocuments(ids) {
  if (!ids.length) return [];
  return sendJson(`${api}/attachments`, "POST", { document_ids: ids });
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

export async function runScenario(body, onProgress) {
  let run = await sendJson(`${api}/runs`, "POST", body);
  while (!finalStates.has(run.state)) {
    onProgress(run.progress, run);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    run = await readJson(`${api}/runs/${encodeURIComponent(run.id)}`);
  }
  if (!run.result) {
    throw new Error("Сценарий не вернул результат. Нужна ручная сверка.");
  }
  return run;
}
