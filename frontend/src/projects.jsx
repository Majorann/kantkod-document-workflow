import React, { useEffect, useRef, useState } from "react";
import { libraryUrl, readJson, RequestError, SourceLink } from "./ui.jsx";

const fieldPattern = /\{\{\s*([\p{L}][\p{L}\p{N}_ -]{0,59})\s*\}\}/gu;
const changeLabels = { replace: "Изменено", insert: "Добавлено", delete: "Удалено" };

function Draft() {
  const [template, setTemplate] = useState("");
  const [values, setValues] = useState(() => new Map());
  const fields = [...new Set(Array.from(template.matchAll(fieldPattern), ([, name]) => name.trim()))];
  const ready = template.trim() && fields.every((name) => values.get(name)?.trim());
  const preview = template.replace(fieldPattern, (placeholder, name) => values.get(name.trim()) || placeholder);

  function download() {
    const url = URL.createObjectURL(new Blob([preview], { type: "text/plain;charset=utf-8" }));
    const link = window.document.createElement("a");
    link.href = url;
    link.download = "проект.txt";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="filing-form">
      <label className="control-label" htmlFor="project-template">Текст шаблона</label>
      <textarea id="project-template" rows={6} maxLength={40000} value={template}
        placeholder="Например, укажите {{Адресат}} в месте подстановки"
        onChange={(event) => setTemplate(event.target.value)} />
      {fields.map((name, index) => (
        <React.Fragment key={name}>
          <label className="control-label" htmlFor={`draft-field-${index}`}>{name}</label>
          <input type="text" id={`draft-field-${index}`} value={values.get(name) ?? ""} maxLength={4000}
            onChange={(event) => {
              const value = event.target.value;
              setValues((current) => new Map(current).set(name, value));
            }} />
        </React.Fragment>
      ))}
      {template.trim() && <pre className="project-preview" aria-label="Предпросмотр проекта">{preview}</pre>}
      <button className="button secondary" type="button" disabled={!ready} onClick={download}>Скачать черновик TXT</button>
    </div>
  );
}

function ChangedLines({ lines, document, label, showPage }) {
  if (!lines.length) return null;
  const groups = Map.groupBy(lines, ({ page }) => page);
  return (
    <div className="source">
      {[...groups].map(([page, excerpts]) => (
        <div key={page}>
          <blockquote>{excerpts.map(({ text }) => text).join("\n")}</blockquote>
          <SourceLink source={{ document_id: document.id, pdf_url: document.pdf_url, page }} showPage={showPage}>
            {label} · стр. {page}
          </SourceLink>
        </div>
      ))}
    </div>
  );
}

export function Projects({ document, documents, showPage }) {
  const [previousId, setPreviousId] = useState("");
  const [request, setRequest] = useState(null);
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);

  const candidates = documents.filter(({ id, indexed_pages: pages }) => id !== document.id && pages.length);
  const previous = candidates.find(({ id }) => id === previousId);

  async function compare(event) {
    event.preventDefault();
    const next = new AbortController();
    controller.current = next;
    setRequest({ pending: true });
    try {
      const { changes } = await readJson(
        `${libraryUrl}/${encodeURIComponent(document.id)}/compare?previous_id=${encodeURIComponent(previousId)}`,
        { signal: next.signal },
      );
      if (!next.signal.aborted) setRequest({ changes });
    } catch (error) {
      if (!next.signal.aborted) setRequest({ error: error.message });
    }
  }

  return (
    <div className="filing">
      <form className="filing-form" onSubmit={compare} aria-busy={!!request?.pending}>
        <label className="control-label" htmlFor="previous-revision">Предыдущая редакция для сравнения с открытым PDF</label>
        <select id="previous-revision" value={previousId} disabled={request?.pending} onChange={(event) => {
          setPreviousId(event.target.value);
          setRequest(null);
        }}>
          <option value="">Выберите PDF</option>
          {candidates.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
        <button className="button primary" type="submit"
          disabled={!previous || !document.indexed_pages.length || request?.pending}>
          {request?.pending ? "Сравниваю…" : "Сравнить текст OCR"}
        </button>
      </form>
      {request?.error && <RequestError message={request.error} />}
      {request?.changes?.length === 0 && <p className="muted" role="status">В распознанном тексте различий нет.</p>}
      {!!request?.changes?.length && (
        <ul className="relationships">
          {request.changes.map((change, index) => (
            <li key={index}>
              <details>
                <summary>{changeLabels[change.kind]} · {index + 1}</summary>
                <ChangedLines lines={change.before} document={previous} label="Предыдущая редакция" />
                <ChangedLines lines={change.after} document={document} label="Открытая редакция" showPage={showPage} />
              </details>
            </li>
          ))}
        </ul>
      )}
      <Draft />
    </div>
  );
}
