import React, { useEffect, useState } from "react";
import { Filing } from "./cases.jsx";
import { Completeness } from "./completeness.jsx";
import { DocumentChat } from "./document-chat.jsx";
import { DocumentStatus } from "./document-status.jsx";
import { Projects } from "./projects.jsx";
import {
  DocumentDate, documentUrl, libraryUrl, pdfPage, PdfLink, RequestError, SourceLink, useResource,
} from "./ui.jsx";

const tabs = [
  { id: "chat", label: "Чат" },
  { id: "relationships", label: "Связи", title: "Связи и приложения" },
  { id: "completeness", label: "Комплектность" },
  { id: "projects", label: "Редакции и черновик" },
  { id: "filing", label: "Дело" },
  { id: "rubrics", label: "Рубрики" },
];
const compactViewport = "(max-width: 760px)";

function DocumentTabs({ active, onChange }) {
  function move(event, index) {
    const destinations = {
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
      ArrowRight: (index + 1) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    };
    const target = tabs[destinations[event.key]];
    if (!target) return;
    event.preventDefault();
    onChange(target.id);
    event.currentTarget.parentElement.querySelector(`#tab-${target.id}`).focus();
  }

  return (
    <div className="work-tabs" role="tablist" aria-label="Работа с документом">
      {tabs.map(({ id, label, title }, index) => (
        <button key={id} type="button" role="tab" id={`tab-${id}`} aria-controls={`panel-${id}`}
          aria-label={title} title={title}
          aria-selected={active === id} tabIndex={active === id ? 0 : -1}
          onClick={() => onChange(id)} onKeyDown={(event) => move(event, index)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function needsReview(item) {
  return item.status !== "matched" || !item.document;
}

function Relationships({ document, showPage }) {
  const details = useResource(`${libraryUrl}/${encodeURIComponent(document.id)}/relationships`);
  const [reviewOnly, setReviewOnly] = useState(false);

  if (details.error) return <RequestError message={details.error} retry={details.retry} />;
  if (!details.data) return <p className="muted" role="status">Ищу упоминания в доступном тексте…</p>;
  if (!document.indexed_pages.length) return <p className="muted">Распознанный текст недоступен для поиска связей.</p>;
  if (!details.data.length) return <p className="muted">В доступном тексте упоминания не найдены.</p>;

  const shown = reviewOnly ? details.data.filter(needsReview) : details.data;

  return (
    <div>
      {details.data.some(needsReview) && (
        <label className="permission review-filter">
          <input type="checkbox" checked={reviewOnly} onChange={(event) => setReviewOnly(event.target.checked)} />
          <span>Только записи, требующие сверки</span>
        </label>
      )}
      <ul className="relationships">
        {shown.map((item, index) => (
          <li key={`${item.evidence.fragment_id}-${index}`}>
            <div className="relation-heading">
              <span className="eyebrow">{item.kind === "attachment" ? "Приложение" : "Ссылка на документ"}</span>
              <span className={`status ${needsReview(item) ? "review" : "matched"}`}>
                {needsReview(item) ? "Нужна сверка" : "Найдено"}
              </span>
            </div>
            <h2>{item.label}</h2>
            {item.document && <p className="relation-target">{item.document.title}</p>}
            <p className="muted">{item.message}</p>
            <blockquote>{item.evidence.quote}</blockquote>
            <div className="relation-actions">
              <SourceLink source={item.evidence} showPage={showPage}>Открыть упоминание · стр. {item.evidence.page}</SourceLink>
              {item.document && (
                <a className="text-link" href={documentUrl(item.document.id)}>Открыть связанный документ</a>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DocumentWorkspace({ document, documents, cases, recognition, rubricControls, chats, chatId, allowModel,
  initialTab = "chat" }) {
  const [tab, setTab] = useState(initialTab);
  const [openedSource, setOpenedSource] = useState(null);
  const [compact, setCompact] = useState(() => window.matchMedia(compactViewport).matches);
  const [startingRecognition, setStartingRecognition] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const active = recognition.status?.active_id === document.id;
  const queued = recognition.status?.queued_ids.includes(document.id);
  const manual = active && recognition.status.active_manual;
  const hasViewer = navigator.pdfViewerEnabled !== false;
  const pdfUrl = openedSource?.href ?? document.pdf_url;

  useEffect(() => {
    const query = window.matchMedia(compactViewport);
    const onResize = (event) => setCompact(event.matches);
    query.addEventListener("change", onResize);
    return () => query.removeEventListener("change", onResize);
  }, []);

  function showPage(source) {
    if (!hasViewer || compact || source.document_id !== document.id) return false;
    setOpenedSource((previous) => ({
      href: pdfPage(source),
      page: source.page,
      revision: (previous?.revision ?? 0) + 1,
    }));
    return true;
  }

  async function startRecognition() {
    setStartingRecognition(true);
    setRecognitionError("");
    try {
      await recognition.start(document.id);
    } catch (error) {
      setRecognitionError(error.message);
    } finally {
      setStartingRecognition(false);
    }
  }

  return (
    <section>
      <header className="document-header">
        <div className="document-title-row">
          <h1 className="document-title" tabIndex={-1}>{document.title}</h1>
          <button type="button" className="button secondary" onClick={startRecognition}
            disabled={!recognition.status || startingRecognition || queued || manual}>
            {startingRecognition || queued ? "В очереди OCR" : manual ? "Распознаю…" : "Распознать"}
          </button>
        </div>
        <div className="metadata">
          {document.number && <span>№ {document.number}</span>}
          {document.date && <DocumentDate date={document.date} />}
        </div>
        <div className="document-status-row">
          <DocumentStatus document={document} />
          {active && !manual && <p className="meta-label" role="status">Идёт фоновое распознавание…</p>}
        </div>
        {(recognitionError || recognition.status?.errors[document.id] || recognition.connectionError) && (
          <RequestError message={recognitionError || recognition.status?.errors[document.id] || recognition.connectionError} />
        )}
        <PdfLink className="button secondary mobile-original" href={document.pdf_url}>Открыть оригинал PDF ↗</PdfLink>
      </header>
      <div className="document-layout">
        <section className="surface pdf-panel" aria-label="Оригинал документа">
          <div className="pdf-heading">
            <span>Оригинал PDF</span>
            {openedSource && <span className="pdf-page" role="status">Стр. {openedSource.page}</span>}
            <PdfLink className="text-link" href={pdfUrl}>Открыть отдельно ↗</PdfLink>
          </div>
          {hasViewer && !compact && (
            <iframe key={openedSource?.revision ?? 0} title="Оригинал документа в PDF" src={pdfUrl} />
          )}
          {!hasViewer && (
            <div className="empty">
              <p>Встроенный просмотр недоступен. Откройте оригинал по ссылке выше.</p>
            </div>
          )}
        </section>
        <section className="surface work-panel" aria-label="Рабочая панель">
          <div className="work-navigation">
            <DocumentTabs active={tab} onChange={setTab} />
          </div>
          <div className="work-chat" role="tabpanel" id="panel-chat" aria-labelledby="tab-chat" hidden={tab !== "chat"}
            tabIndex={document.indexed_pages.length ? undefined : 0}>
            {document.indexed_pages.length ? (
              <DocumentChat key={chatId} chatId={chatId} active={tab === "chat"} document={document}
                chats={chats} showPage={showPage} openTab={(target) => {
                setTab(target);
                window.document.getElementById(`tab-${target}`)?.focus();
              }} />
            ) : <p className="chat-unavailable" role="status">Чтобы задать вопрос по документу, нажмите «Распознать».</p>}
          </div>
          <div className="tab-content" role="tabpanel" id="panel-relationships" aria-labelledby="tab-relationships" tabIndex={0}
            hidden={tab !== "relationships"}>
            <h2 className="work-section-title">Приложения и связи</h2>
            {tab === "relationships" && <Relationships document={document} showPage={showPage} />}
          </div>
          <div className="tab-content" role="tabpanel" id="panel-filing" aria-labelledby="tab-filing" tabIndex={0}
            hidden={tab !== "filing"}>
            <Filing document={document} cases={cases} />
          </div>
          <div className="tab-content" role="tabpanel" id="panel-completeness" aria-labelledby="tab-completeness"
            hidden={tab !== "completeness"}>
            <Completeness document={document} allowModel={allowModel} showPage={showPage} recognition={recognition}
              active={tab === "completeness"} />
          </div>
          <div className="tab-content" role="tabpanel" id="panel-projects" aria-labelledby="tab-projects"
            hidden={tab !== "projects"}>
            <Projects document={document} documents={documents} showPage={showPage} />
          </div>
          <div className="tab-content" role="tabpanel" id="panel-rubrics" aria-labelledby="tab-rubrics" tabIndex={0}
            hidden={tab !== "rubrics"}>
            {rubricControls}
          </div>
        </section>
      </div>
    </section>
  );
}
