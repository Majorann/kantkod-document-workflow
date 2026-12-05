import { locationLabel } from "./scenario-fields.js";
import React, { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { PackagePairReview } from "./scenario-package-review.jsx";
import { openDocumentDraft, resultDraftSources } from "./document-draft-entry.js";
import { scenarioIconPaths } from "./scenario-icons.js";

const paths = {
  ...scenarioIconPaths,
  plus: "M12 5v14M5 12h14",
  at: "M16 7v7a2 2 0 0 0 4 0v-2a8 8 0 1 0-5 7m1-8a4 4 0 1 0-1 3",
  send: "M12 19V5m-6 6 6-6 6 6",
  close: "m6 6 12 12M6 18 18 6",
  file: "M6 3h8l4 4v14H6zM14 3v5h4",
  external: "M13 5h6v6m0-6-9 9m7-1v6H5V7h6",
  copy: "M8 8h12v12H8zM15 4H4v11",
  message: "M20 16a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2z",
  refresh: "M19 11a7 7 0 1 0-2 6m2-11v5h-5",
};

export function ScenarioIcon({ name }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name] ?? paths.settings} />
    </svg>
  );
}

function SourceCard({ source, onSendToModel }) {
  const page = source.location.kind === "pdf" ? source.location.page : null;
  return (
    <article className="scenario-source">
      <span className={`scenario-file-icon scenario-file-${source.format}`}><ScenarioIcon name="file" /></span>
      <div>
        <strong>{source.title}</strong>
        <small>{locationLabel(source)}</small>
        <blockquote>{source.quote}</blockquote>
      </div>
      <div className="scenario-source-actions">
        <a href={source.original_url} target="_blank" rel="noreferrer" className="scenario-source-open">
          {page ? `Открыть стр. ${page}` : "Открыть файл"} <ScenarioIcon name="external" />
        </a>
        {onSendToModel && source.quote.length <= 1200 && (
          <button type="button" className="scenario-source-model" onClick={() => onSendToModel([source.id])}
            title="Передать ИИ Ассистент эту выдержку и текущий запрос">
            Отправить выдержку в ИИ Ассистент
          </button>
        )}
      </div>
    </article>
  );
}

export const finalStates = new Set(["completed", "cancelled", "failed"]);
const statusLabels = {
  confirmed: "Подтверждено", potential: "Потенциальное замечание", needs_review: "Нужна сверка",
  not_found: "Не найдено", not_checked: "Не проверено", unavailable: "Недоступно",
};
const findingLabels = {
  confirmed_missing_appendix: "Подтверждено отсутствие приложения",
  package_document_not_attached: "Документ не приложен",
};
const tablePlugins = [remarkGfm];
const sourceLinks = {
  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
};
const phases = {
  queued: "Ожидает запуска", local: "Обрабатываю документы", extracting: "Извлекаю текст",
  blocks: "Проверяю блоки", cross_check: "Сверяю между блоками", done: "Готово",
};

function LibrarySearchReply({ result }) {
  return <>
    <p>{result.message}</p>
    {result.answer && <p>{result.answer}</p>}
    {result.evidence.length > 0 && <ul>
      {result.evidence.map((entry, index) => <li key={index}>
        <a href={entry.pdf_url} target="_blank" rel="noreferrer">{entry.title} · стр. {entry.page}</a>
        <blockquote>{entry.quote}</blockquote>
      </li>)}
    </ul>}
    {result.documents.length > 0 && <ul>
      {result.documents.slice(0, 20).map(({ id, title }) => <li key={id}>
        <a href={`/api/v1/library/${encodeURIComponent(id)}/pdf`} target="_blank" rel="noreferrer">{title}</a>
      </li>)}
    </ul>}
  </>;
}

export function ScenarioReply({ turn, busy, onCancel, onFollowUp, onRerun, onAttach, onSendToModel, canReviewPackage, topics = {} }) {
  const [copyState, setCopyState] = useState("");
  const run = turn.run;
  const result = run?.result;
  const pending = !turn.error && (!run || !finalStates.has(run.state));
  const sources = result?.sources ?? [];
  const sourceById = new Map(sources.map((source) => [source.id, source]));
  const webSources = result?.web_sources ?? [];
  const hasConsultation = result?.operations.some(({ operation }) => operation === "consultation");
  const inlineSources = (item) => ["search", "summary", "full_ai"].includes(item.operation) && item.source_ids.map((id) => {
    const source = sourceById.get(id);
    return source && <React.Fragment key={id}>{" "}
      <a href={source.original_url} target="_blank" rel="noreferrer">{source.title} · {locationLabel(source)}</a>
    </React.Fragment>;
  });
  const sendToModel = !pending && !busy ? onSendToModel : null;
  const findings = result?.findings ?? [];
  const aiSummary = findings.find((item) => item.code === "ai_summary" || item.code === "ai_search");
  const aiTable = findings.find((item) => item.code === "ai_task_table");
  const primaryFindings = aiSummary ? [aiSummary] : aiTable ? [] : findings.filter((item) =>
    (item.operation === "search" || item.operation === "summary") && item.status === "confirmed"
  ).slice(0, 3);
  const details = findings.filter((item) => item !== aiTable && !primaryFindings.includes(item) && !(
    item.operation === "search" && item.status === "not_found" && !item.detail
  ));
  const counts = new Map();
  for (const item of details) {
    const label = findingLabels[item.code] ?? statusLabels[item.status];
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const summaryExcerpts = turn.scenario === "summary" && sendToModel && !aiSummary && !aiTable
    ? sources.filter(({ quote }) => quote.length <= 1200).slice(0, 8)
    : [];
  const missing = (result?.actions ?? []).filter(({ type }) => type === "attach_missing");
  const draftSources = resultDraftSources(result, turn.libraryResult);
  const packageDocuments = result?.coverage.find(({ operation }) => operation === "package")?.documents
    .filter(({ format, state }) => format === "pdf" && state !== "skipped").map(({ document_id }) => document_id);

  return (
    <article className="scenario-turn">
      <div className="scenario-question">
        <span className="scenario-mode-tag"><ScenarioIcon name={turn.icon ?? "search"} />{turn.title}
          {turn.summaryFormat === "tasks" && " · Таблица поручений"}
        </span>
        {turn.labels.length > 0 && <span className="scenario-question-scope">{turn.labels.join(" · ")}</span>}
        {turn.question && <p>{turn.question}</p>}
      </div>
      <div className="scenario-assistant">
        <span className="scenario-assistant-mark" aria-hidden="true">К</span>
        <div className="scenario-reply">
          <h2>КАНТКОД</h2>
          {turn.error && <p className="scenario-error" role="alert">{turn.error}</p>}
          {turn.libraryResult && <LibrarySearchReply result={turn.libraryResult} />}
          {pending && (
            <div className="scenario-progress" role="status">
              {run?.state === "cancelling" ? "Останавливаю…" : phases[run?.progress.phase ?? "queued"]}
              {run?.progress.total > 0 && ` · ${run.progress.completed} / ${run.progress.total}`}
              {run?.id && run.state !== "cancelling" && <button type="button" onClick={() => onCancel(run.id)}>Отменить</button>}
            </div>
          )}
          {run?.state === "cancelled" && <p role="status">Запуск отменён.</p>}
          {run?.state === "failed" && <p role="status">Запуск прерван.</p>}
          {result && turn.scenario === "change_impact" && !pending && result.markdown && (
            <div className="scenario-impact-message">
              <ReactMarkdown components={sourceLinks} skipHtml>{result.markdown}</ReactMarkdown>
            </div>
          )}
          {result && turn.scenario !== "change_impact" && (
            <>
              {result.ai.some(({ state }) => state === "completed" || state === "partial") && (
                <small className="scenario-ai-label">С участием ИИ Ассистент</small>
              )}
              {hasConsultation && <div className="scenario-consultation-answer">
                <ReactMarkdown skipHtml components={{
                  a: ({ href, children }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
                }}>{result.markdown}</ReactMarkdown>
              </div>}
              {!hasConsultation && result.operations.map((operation) => <p key={operation.operation}>{operation.summary}</p>)}
              {!result.operations.length && <p>{result.summary}</p>}
              {!hasConsultation && primaryFindings.map((item, index) => (
                <p className="scenario-answer-line" key={index}>
                  {item.topic && topics[item.topic] && <strong>{topics[item.topic]} · </strong>}
                  {item.detail || item.title}{inlineSources(item)}
                </p>
              ))}
               {!hasConsultation && aiTable && <div className="scenario-task-table">
                 <ReactMarkdown remarkPlugins={tablePlugins} skipHtml>{aiTable.detail}</ReactMarkdown>
               </div>}
              {summaryExcerpts.length > 0 && (
                <details className="scenario-details scenario-summary-consent">
                  <summary>{turn.summaryFormat === "tasks" ? "Заполнить таблицу с ИИ Ассистентом" : "Сводка с ИИ Ассистентом"}</summary>
                  <p>ИИ Ассистент получит текст запроса и выдержки из списка.</p>
                  <ul>{summaryExcerpts.map((source) => (
                    <li key={source.id}><strong>{source.title}</strong><blockquote>{source.quote}</blockquote></li>
                  ))}</ul>
                  <button type="button" onClick={() => sendToModel(summaryExcerpts.map(({ id }) => id))}>
                    Подтвердить и отправить выдержки
                  </button>
                </details>
              )}
              {!hasConsultation && details.length > 0 && (
                <details className="scenario-details">
                  <summary>Замечания и результаты · {details.length}</summary>
                  <div className="scenario-result-counts">
                    {[...counts].map(([label, count]) => <span key={label}>{label} · {count}</span>)}
                  </div>
                  <ul>
                    {details.map((item, index) => (
                      <li key={index}>
                        {item.operation === "package" && <small>{findingLabels[item.code] ?? statusLabels[item.status]} · </small>}
                        <strong>{item.title}</strong>{item.detail && item.detail !== item.title && <p>{item.detail}</p>}
                        {inlineSources(item)}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {sources.length > 0 && (
                <section aria-label="Источники" className="scenario-sources">
                  <SourceCard source={sources[0]} onSendToModel={sendToModel} />
                  {sources.length > 1 && <details className="scenario-details">
                    <summary>Другие источники · {sources.length - 1}</summary>
                    <div className="scenario-more-sources">
                      {sources.slice(1).map((source) => <SourceCard key={source.id} source={source} onSendToModel={sendToModel} />)}
                    </div>
                  </details>}
                </section>
              )}
              {webSources.length > 0 && (
                <details className="scenario-details">
                  <summary>Интернет-источники · {webSources.length}</summary>
                  <ul>{webSources.map((source) => (
                    <li key={source.id}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>
                  ))}</ul>
                </details>
              )}
              {missing.length > 0 && (
                <div className="scenario-reply-actions">
                  {missing.map((item, index) => <button key={index} type="button" onClick={onAttach}><ScenarioIcon name="plus" />{item.label}</button>)}
                </div>
              )}
               {canReviewPackage && !pending && !!packageDocuments?.length &&
                 details.some((item) => item.operation === "package" && item.source_ids.length === 2 &&
                   (item.status === "needs_review" || item.status === "potential")) &&
                 <PackagePairReview documentIds={packageDocuments} busy={busy} />}
              {(result.errors.length > 0 || result.limitations.length > 0 || result.coverage.some(({ documents }) =>
                documents.some(({ state }) => state !== "processed"))) && (
                <details className="scenario-details">
                  <summary>Охват и ограничения</summary>
                  {[...result.errors, ...result.limitations].map((item, index) => <p key={index}>{item.message}</p>)}
                  {result.coverage.flatMap((coverage) => coverage.documents.map((doc) => (
                    <div key={`${coverage.operation}/${doc.document_id}`}>
                      <p><strong>{turn.documents.find(({ id }) => id === doc.document_id)?.title ?? doc.document_id}</strong>
                        {doc.total_pages != null && ` · страниц с текстом ${doc.text_pages ?? 0} из ${doc.total_pages}`}
                        {doc.fully_processed_pages != null && ` · полностью проверено ${doc.fully_processed_pages}`}
                      </p>
                      {doc.reason && <p>{doc.reason}</p>}
                      {doc.skipped_pages?.map(({ page, reason }) => <p key={page}>Стр. {page} · {reason}</p>)}
                    </div>
                  )))}
                </details>
              )}
            </>
          )}
          {draftSources.length > 0 && <div className="scenario-reply-actions">
            <button type="button" aria-haspopup="dialog" onClick={(event) => openDocumentDraft(draftSources, event.currentTarget)}>
              Создать документ по источникам
            </button>
          </div>}
          {!pending && (
            <div className="scenario-reply-actions">
              {result?.markdown && <button type="button" onClick={async () => {
                try {
                  await navigator.clipboard.writeText(result.markdown);
                  setCopyState("Скопировано");
                } catch {
                  setCopyState("Не удалось скопировать");
                }
              }}><ScenarioIcon name="copy" />{copyState || "Копировать"}</button>}
              <button type="button" disabled={busy} onClick={() => onFollowUp(turn)}>
                <ScenarioIcon name="message" />Уточнить
              </button>
              {!turn.modelReply && <button type="button" disabled={busy} onClick={() => onRerun(turn)}>
                <ScenarioIcon name="refresh" />Повторить
              </button>}
            </div>
          )}
        </div>
      </div>
    </article>
  );
}
