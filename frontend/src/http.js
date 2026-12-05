export const libraryUrl = "/api/v1/library";

export async function readJson(path, options) {
  const unavailable = "Сервис временно недоступен.";
  const response = await fetch(path, options).catch((error) => {
    if (error.name === "AbortError") throw error;
    throw new Error(unavailable);
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw Object.assign(new Error(typeof body?.detail === "string" ? body.detail : unavailable), {
      status: response.status,
    });
  }
  return response.json().catch(() => {
    throw new Error(unavailable);
  });
}

export function sendJson(path, method, body, signal) {
  return readJson(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });
}

export function searchLibrary(question, allowModel, documentId, signal) {
  const bareNumber = question.length < 400 && /^\d[\p{L}\d/-]*$/u.test(question) && !/^\d{4}-\d{2}-\d{2}$/.test(question);
  return sendJson(`${libraryUrl}/search`, "POST", {
    question: bareNumber ? `№${question}` : question,
    allow_model: allowModel,
    document_id: documentId,
  }, signal);
}
