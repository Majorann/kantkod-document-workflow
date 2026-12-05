export const libraryUrl = "/api/v1/library";

export async function readJson(path, options) {
  const unavailable = "Сервис временно недоступен.";
  const response = await fetch(path, options).catch((error) => {
    if (error.name === "AbortError") throw error;
    throw new Error(unavailable);
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(typeof body?.detail === "string" ? body.detail : unavailable);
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
