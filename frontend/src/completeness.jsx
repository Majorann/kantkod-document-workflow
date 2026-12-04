import React, { useEffect, useRef, useState } from "react";
import { libraryUrl, readJson, RequestError, SourceLink, useResource } from "./ui.jsx";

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

export function Completeness({ documents = [], document, allowModel, showPage, recognition, active = true }) {
  const [selectedId, setSelectedId] = useState("");
  const selected = document ?? documents.find(({ id }) => id === selectedId);
  const Heading = document ? "h2" : "h1";
  return (
    <section id="completeness" aria-label="Проверка комплектности">
      <Heading tabIndex={-1}>Проверка комплектности</Heading>
      {!document && (
        <div className="surface card">
          <label htmlFor="completeness-document">Документ для проверки</label>
          <select id="completeness-document" value={selectedId} onChange={(event) => setSelectedId(event.target.value)}>
            <option value="">Выберите документ</option>
            {documents.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
          </select>
        </div>
      )}
      {selected && <DocumentCheck key={selected.id} document={selected} allowModel={allowModel} showPage={showPage}
        recognition={recognition} active={active} />}
    </section>
  );
}

function DocumentCheck({ document, allowModel, showPage, recognition, active }) {
  const documentId = document.id;
  const status = recognition.status;
  const recognizing = status?.active_id === documentId || status?.queued_ids.includes(documentId);
  const endpoint = `${libraryUrl}/${encodeURIComponent(documentId)}/completeness`;
  const review = useResource(active ? endpoint : null, status?.revision);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [reviewOnly, setReviewOnly] = useState(false);
  const request = useRef(null);
  const [startingOcr, setStartingOcr] = useState(false);

  useEffect(() => () => request.current?.abort(), []);

  async function recognize() {
    setStartingOcr(true);
    setError("");
    try {
      await recognition.start(documentId);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setStartingOcr(false);
    }
  }

  async function submit(event) {
    event.preventDefault();
    if (request.current || recognizing || startingOcr) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    setRunning(true);
    setError("");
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
          review.setData(null);
          review.retry();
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

  const result = review.data?.result;
  const checks = result?.checks ?? [];
  const visible = checks.map((check, index) => ({ check, index })).filter(
    ({ check }) => !reviewOnly || ["needs_review", "external_source_unavailable"].includes(check.status),
  );

  return (
    <>
      <form className="surface card" onSubmit={submit}>
        {review.data && <Coverage document={document} review={review.data} showPage={showPage} />}
        <div className="actions">
          <button className="button primary" type="submit" disabled={running || recognizing || startingOcr}>
            {review.data?.stale ? "Проверить приложения заново" : "Проверить приложения"}
          </button>
          {review.data?.missing_pages.length > 0 && (
            <button type="button" className="button secondary" onClick={recognize}
              disabled={!status || running || recognizing || startingOcr}>
              {document.indexed_pages.length ? "Распознать заново" : "Распознать PDF"}
            </button>
          )}
        </div>
      </form>
      {running && <p role="status">В работе</p>}
      {(recognizing || startingOcr) && <p role="status">Идёт распознавание PDF…</p>}
      {!review.data && !review.error && !running && <p role="status">Загружаю сведения о проверке…</p>}
      {review.error && <RequestError message={review.error} retry={review.retry} />}
      {error && <p role="alert">{error}</p>}
      {status?.errors[documentId] && <RequestError message={status.errors[documentId]} />}
      {review.data?.stale && <p role="status">Сохранённая проверка устарела. Проверьте приложения заново.</p>}
      {result && !review.error && !running && !recognizing && !startingOcr && (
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
    </>
  );
}

function Coverage({ document, review, showPage }) {
  if (review.total_pages === null) return <p>Не удалось определить число страниц PDF.</p>;
  const { total_pages: total, missing_pages: missing } = review;
  return (
    <div className="check-coverage">
      <p>Страниц с распознанным текстом: {total - missing.length} из {total}.</p>
      {missing.length > 0 && (
        <details open={missing.length <= 8 ? true : undefined}>
          <summary>Страницы без распознанного текста ({missing.length})</summary>
          <div className="actions">
            {missing.map((page) => (
              <SourceLink key={page} source={{ document_id: document.id, pdf_url: document.pdf_url, page }}
                showPage={showPage}>Открыть стр. {page}</SourceLink>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
