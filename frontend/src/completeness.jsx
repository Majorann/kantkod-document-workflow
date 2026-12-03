import React, { useEffect, useRef, useState } from "react";
import { SourceLink } from "./ui.jsx";

const analysisUrl = "/api/v1/analyses";
const statusLabels = {
  pass: "Приложение найдено",
  mismatch: "Приложение отсутствует",
  needs_review: "Нужна ручная сверка",
  external_source_unavailable: "Внешний источник недоступен",
};
const evidenceLabels = { reference: "Ссылка", appendix: "Заголовок", context: "Контекст", external: "Внешний источник" };
const localPdfUrl = /^\/api\/v1\/library\/[a-zA-Z0-9_-]+\/pdf(?:#page=[1-9]\d*)?$/;

function CheckRow({ check, document, showPage }) {
  return (
    <article className="surface card completeness-row">
      <h3>{check.expected_appendix}</h3>
      <p className="muted">{check.position.label}</p>
      <dl className="document-details">
        <dt>Статус</dt><dd className={`check-status ${check.status}`}>{statusLabels[check.status]}</dd>
        <dt>Страница</dt><dd>{check.found_page ?? "—"}</dd>
        <dt>Причина</dt><dd>{check.reason}</dd>
      </dl>
      {check.evidence.length > 0 && (
        <details>
          <summary>Открыть доказательства</summary>
          {check.evidence.map((item, index) => {
            const page = document && item.pdf_url?.startsWith(document.pdf_url)
              ? /^#page=([1-9]\d*)$/.exec(item.pdf_url.slice(document.pdf_url.length))
              : null;
            return (
              <div key={`${item.side}-${item.fragment_id}-${index}`} className="check-evidence">
                <p><strong>{evidenceLabels[item.side]}</strong> · {item.locator}</p>
                <p className="muted">{item.source}</p>
                <blockquote>{item.quote}</blockquote>
                {page ? (
                  <SourceLink source={{ document_id: document.id, pdf_url: document.pdf_url, page: Number(page[1]) }}
                    showPage={showPage}>Открыть стр. {page[1]}</SourceLink>
                ) : localPdfUrl.test(item.pdf_url ?? "") && (
                  <a href={item.pdf_url} target="_blank" rel="noreferrer">Открыть {item.pdf_url.includes("#page=") ? "страницу в PDF" : "PDF"}</a>
                )}
              </div>
            );
          })}
        </details>
      )}
    </article>
  );
}

export function Completeness({ documents, document, readJson, allowModel, showPage }) {
  const [selectedId, setSelectedId] = useState("");
  const documentId = document?.id ?? selectedId;
  const Heading = document ? "h2" : "h1";
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const request = useRef(null);

  useEffect(() => () => request.current?.abort(), []);

  async function submit(event) {
    event.preventDefault();
    if (request.current || !documentId) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setRunning(true);
    setError("");
    setResult(null);
    setReviewOnly(false);
    const timeout = window.setTimeout(() => controller.abort("timeout"), 30000);
    try {
      const state = await readJson(allowModel ? `${analysisUrl}?allow_model=true` : analysisUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset_id: documentId }),
        signal,
      });
      while (!signal.aborted) {
        const next = await readJson(`${analysisUrl}/${state.analysis_id}/result`, { signal });
        if (next.state !== "running") {
          setResult(next);
          break;
        }
        await new Promise((resolve) => window.setTimeout(resolve, 300));
      }
    } catch (failure) {
      if (!signal.aborted) setError(failure.message);
    } finally {
      window.clearTimeout(timeout);
      if (signal.reason === "timeout") setError("Проверка заняла больше 30 секунд. Повторите запуск.");
      request.current = null;
      if (!signal.aborted || signal.reason === "timeout") setRunning(false);
    }
  }

  const checks = result?.checks ?? [];
  const visible = checks.map((check, index) => ({ check, index })).filter(
    ({ check }) => !reviewOnly || ["needs_review", "external_source_unavailable"].includes(check.status),
  );

  return (
    <section id="completeness" aria-label="Проверка комплектности">
      <Heading tabIndex={-1}>Проверка комплектности</Heading>
      <form className="surface card" onSubmit={submit}>
        <div className="actions">
          {!document && <label htmlFor="completeness-document">Документ для проверки</label>}
          {!document && <select id="completeness-document" value={documentId} disabled={running}
            onChange={(event) => {
              setSelectedId(event.target.value);
              setResult(null);
              setError("");
            }}>
            <option value="">Выберите документ</option>
            {documents.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
          </select>}
          <button className="button primary" type="submit" disabled={!documentId || running}>Проверить приложения</button>
        </div>
      </form>
      {running && <p role="status">В работе</p>}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p role="status">Проверка завершена. Строк: {checks.length}.</p>
          <p className="muted">{result.mock ? "Локальная проверка" : "Предложения DeepSeek сверены по OCR"}</p>
          <label className="permission">
            <input type="checkbox" checked={reviewOnly} onChange={(event) => setReviewOnly(event.target.checked)} />
            Только ручная сверка
          </label>
          {visible.length === 0 && <p>{reviewOnly ? "Строк для ручной сверки нет." : "Строк проверки нет."}</p>}
          {visible.map(({ check, index }) => (
            <CheckRow key={`${check.position.id}-${index}`} check={check} document={document} showPage={showPage} />
          ))}
        </>
      )}
    </section>
  );
}
