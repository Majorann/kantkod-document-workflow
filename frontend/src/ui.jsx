import React, { useCallback, useEffect, useRef, useState } from "react";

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

export function useResource(path) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    readJson(path, { signal: controller.signal }).then((value) => {
      if (!controller.signal.aborted) setData(value);
    }).catch((failure) => {
      if (!controller.signal.aborted) setError(failure.message);
    });
    return () => controller.abort();
  }, [path, attempt]);

  const retry = useCallback(() => {
    setError("");
    setAttempt((value) => value + 1);
  }, []);

  return { data, setData, error, retry };
}

export function useSearch(documentId = null) {
  const [request, setRequest] = useState(null);
  const controller = useRef(null);

  useEffect(() => () => controller.current?.abort(), []);

  function reset() {
    controller.current?.abort();
    setRequest(null);
  }

  async function search(question, allowModel) {
    controller.current?.abort();
    const next = new AbortController();
    controller.current = next;
    setRequest({ question, pending: true });

    const bareNumber = /^\d[\p{L}\d/-]*$/u.test(question) && !/^\d{4}-\d{2}-\d{2}$/.test(question);
    try {
      const result = await sendJson(`${libraryUrl}/search`, "POST", {
        question: !documentId && bareNumber ? `№ ${question}` : question,
        document_id: documentId,
        allow_model: allowModel,
      }, next.signal);
      if (!next.signal.aborted) setRequest({ question, result });
    } catch (error) {
      if (!next.signal.aborted) setRequest({ question, error: error.message });
    }
  }

  return { request, reset, search };
}

export function SearchForm({ id, label, placeholder, action, pending, onSearch, onClear, compact = false }) {
  const [question, setQuestion] = useState("");

  function submit(event) {
    event.preventDefault();
    if (question.trim()) onSearch(question.trim());
  }

  return (
    <form className="search-form" role="search" aria-label={label} onSubmit={submit} aria-busy={!!pending}>
      {!compact && <label className="control-label" htmlFor={id}>{label}</label>}
      <div className="input-row">
        <input id={id} type="search" aria-label={compact ? label : undefined}
          value={question} placeholder={placeholder} maxLength={400} required
          onChange={(event) => {
            const value = event.target.value;
            setQuestion(value);
            if (!value.trim()) onClear();
          }} />
        <button className={compact ? "button primary search-icon-button" : "button primary"}
          type="submit" disabled={pending || !question.trim()}
          aria-label={compact ? (pending ? "Ищу…" : action) : undefined}>
          {compact ? (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" aria-hidden="true">
              <circle cx="10.5" cy="10.5" r="5.5" />
              <path d="m15 15 4 4" />
            </svg>
          ) : pending ? "Ищу…" : action}
        </button>
      </div>
    </form>
  );
}

export function DocumentDate({ date }) {
  if (!date) return <span aria-label="Дата не указана">—</span>;
  return <time dateTime={date}>{date.split("-").reverse().join(".")}</time>;
}

export function documentUrl(id) {
  return `#/documents/${encodeURIComponent(id)}`;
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
