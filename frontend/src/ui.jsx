import React, { useCallback, useEffect, useState } from "react";

export const libraryUrl = "/api/v1/library";

export function pdfLabel(title) {
  return /\.pdf$/i.test(title) ? title : `${title}.pdf`;
}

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

export function uploadPdf(file, caseId) {
  if (!/\.pdf$/i.test(file.name)) throw new Error("Выберите PDF-файл.");
  const query = new URLSearchParams({ filename: file.name });
  if (caseId) query.set("case_id", caseId);
  return readJson(`${libraryUrl}?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: file,
  });
}

export function useResource(path, revision) {
  const [data, setData] = useState(null);
  const [dataRevision, setDataRevision] = useState(revision);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    readJson(path, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) {
        setData(value);
        setDataRevision(revision);
        setError("");
      }
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [path, attempt, revision]);

  const retry = useCallback(() => {
    setError("");
    setAttempt((value) => value + 1);
  }, []);

  return { data: dataRevision === revision ? data : null, setData, error, retry };
}

export function searchLibrary(question, allowModel, documentId) {
  const bareNumber = question.length < 400 && /^\d[\p{L}\d/-]*$/u.test(question) && !/^\d{4}-\d{2}-\d{2}$/.test(question);
  return sendJson(`${libraryUrl}/search`, "POST", {
    question: bareNumber ? `№${question}` : question,
    allow_model: allowModel,
    document_id: documentId,
  });
}

export function DocumentDate({ date }) {
  if (!date) return <span aria-label="Дата не указана">—</span>;
  return <time dateTime={date}>{date.split("-").reverse().join(".")}</time>;
}

export function searchUrl(threadId, section = "search") {
  const base = `#/${section}`;
  return threadId ? `${base}/${encodeURIComponent(threadId)}` : base;
}

export function documentUrl(id, chatId) {
  const base = `#/documents/${encodeURIComponent(id)}`;
  return chatId ? `${base}/${encodeURIComponent(chatId)}` : base;
}

export function inventoryUrl(caseId, documentId) {
  const base = "#/cases";
  if (!caseId) return base;
  const selectedCase = `${base}/${encodeURIComponent(caseId)}`;
  return documentId ? `${selectedCase}/${encodeURIComponent(documentId)}` : selectedCase;
}

export function pdfPage(excerpt) {
  return `${excerpt.pdf_url.split("#")[0]}#page=${excerpt.page}`;
}

export function PdfLink({ href, children, className = "" }) {
  return <a className={className} href={href} target="_blank" rel="noreferrer">{children}</a>;
}

export function SourceLink({ source, children, showPage }) {
  return (
    <a className="button secondary" href={pdfPage(source)} target="_blank" rel="noreferrer"
      onClick={(event) => {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        if (showPage?.(source)) event.preventDefault();
      }}>
      {children}
    </a>
  );
}

export function RequestError({ message, retry }) {
  return (
    <div className="request-error" role="alert">
      <p>{message}</p>
      {retry && <button className="button secondary" type="button" onClick={retry}>Повторить</button>}
    </div>
  );
}

export function Answer({ result, showPage, showDocumentTitle = false }) {
  if (!result.answer && !result.evidence.length) {
    return <p className="muted" role="status">{result.message}</p>;
  }

  return (
    <div className="answer-block" aria-live="polite">
      {result.answer ? (
        <p className="answer">{result.answer}</p>
      ) : (
        <p className="muted">{result.message}</p>
      )}
      {result.evidence.map((excerpt) => (
        <div className="source" key={excerpt.fragment_id}>
          <div className="source-label">
            {showDocumentTitle ? `${excerpt.title} · ` : "Выдержка · "}стр. {excerpt.page}
          </div>
          <blockquote>{excerpt.quote}</blockquote>
          <SourceLink source={excerpt} showPage={showPage}>Показать стр. {excerpt.page}</SourceLink>
        </div>
      ))}
    </div>
  );
}
