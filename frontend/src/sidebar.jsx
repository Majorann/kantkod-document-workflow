import React, { useEffect, useRef, useState } from "react";
import { acceptsCaseDrop, caseDropContents, documentDragType } from "./cases.jsx";
import { emptyThreads, searchChatScope, threadTitle } from "./chat-history.js";
import { ChatIcon } from "./chat-icons.jsx";
import { RubricBatchControls, RubricFilter } from "./rubrics.jsx";
import { documentUrl, inventoryUrl, pdfLabel, searchUrl } from "./ui.jsx";

const narrowScreen = "(max-width: 760px)";
const documentOrder = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
const icons = {
  panel: "M4 5h16v14H4zM10 5v14",
  search: "M20 20l-4.5-4.5M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0Z",
  library: "M4 5h4v14H4zM10 5h4v14h-4zM16 6l3-1 4 13-3 1z",
  cases: "M3 8V5h6l2 3h10v11H3zM8 13h8m-8 3h5",
  document: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6",
  completeness: "M6 3h8l4 4v14H6zM14 3v5h4m-9 7 2 2 4-4",
  packageCheck: "M8 3h10v13H8zM5 7v13h10M11 7h4m-4 4h4",
  templates: "M6 3h8l4 4v14H6zM14 3v5h4M12 11v6m-3-3h6",
  filter: "M4 6h16M7 12h10M10 18h4",
  plus: "M12 5v14M5 12h14",
  chevron: "m9 6 6 6-6 6",
  settings: "M10 3h4l.5 2.4 1.7 1 2.3-.8 2 3.4-1.8 1.6v2l1.8 1.6-2 3.4-2.3-.8-1.7 1L14 20h-4l-.5-2.2-1.7-1-2.3.8-2-3.4 1.8-1.6v-2L3.5 9l2-3.4 2.3.8 1.7-1zM15 11.6a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
};

function Icon({ name }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={icons[name]} />
    </svg>
  );
}

function ThreadTitle({ title }) {
  const clip = useRef(null);
  function measure() {
    const element = clip.current;
    const distance = Math.max(0, element.firstElementChild.scrollWidth - element.clientWidth);
    element.style.setProperty("--title-overflow", `${distance}px`);
    element.dataset.overflow = distance > 0 ? "true" : "false";
  }
  return <span className="drawer-title-clip" ref={clip} onMouseEnter={measure} onFocus={measure}><span>{title}</span></span>;
}

function HistoryLinks({ chats, documents, threadId, onSelect, filter }) {
  const threads = chats.history.get(searchChatScope) ?? emptyThreads;
  const documentThreads = documents.flatMap((document) =>
    (chats.history.get(document.id) ?? emptyThreads).map((thread) => ({ document, thread })),
  );
  return (
    <div className="drawer-list">
      {((filter === "search" && !threads.length) || (filter === "documents" && !documentThreads.length) || (filter === "all" && !threads.length && !documentThreads.length)) &&
        <p className="drawer-message">Здесь появятся ваши чаты.</p>}
      {filter !== "documents" && <ul aria-label="Чаты поиска">
        {threads.map((thread) => (
          <li key={thread.id}>
            <a className="drawer-item" href={searchUrl(thread.id)} onClick={onSelect}
              aria-current={threadId === thread.id ? "page" : undefined} title={threadTitle(thread)}>
              <ChatIcon /><span className="drawer-thread-title"><ThreadTitle title={threadTitle(thread)} /></span>
            </a>
          </li>
        ))}
      </ul>}
      {filter !== "search" && documentThreads.length > 0 && (
        <>
          <h2 className="drawer-message">Чаты документов</h2>
          <ul>
            {documentThreads.map(({ document, thread }) => (
              <li key={`${document.id}/${thread.id}`}>
                <a className="drawer-item" href={documentUrl(document.id, thread.id)} onClick={onSelect}
                  title={threadTitle(thread)}>
                  <ChatIcon />
                  <span className="drawer-thread-title"><ThreadTitle title={threadTitle(thread)} />
                    <span className="drawer-thread-document">{document.title}</span>
                  </span>
                </a>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

export function Sidebar({ page, threadId, library, cases, chats, allowModel, onAllowModelChange, recognition,
  rubrics, onRubricsRefresh, rubricFilter, onRubricFilterChange, onCreateCase, onDropCase }) {
  const [chatFilter, setChatFilter] = useState("all");
  const [open, setOpen] = useState(() => page.section !== "package-check" && !window.matchMedia(narrowScreen).matches);
  const [savingRecognition, setSavingRecognition] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const [expandedCases, setExpandedCases] = useState({});
  const [dropTarget, setDropTarget] = useState(null);
  const toggle = useRef(null);
  const settings = useRef(null);
  const inventory = page.section === "cases";
  const searching = page.section === "search";
  const checking = page.section === "completeness";
  const checkingPackage = page.section === "package-check";
  const creating = page.section === "templates";
  const railSection = creating ? "templates" : checkingPackage ? "package-check" : checking ? "checking" : searching ? "search" : inventory ? "cases" : "library";
  const resource = inventory ? cases : library;
  const rubricIds = rubricFilter === "*" ? null : new Set(
    rubricFilter === "" ? (rubrics ?? []).flatMap((rubric) => rubric.document_ids) :
      (rubrics ?? []).find((rubric) => rubric.id === rubricFilter)?.document_ids ?? [],
  );
  const items = inventory ? cases.data ?? [] : (library.data ?? []).filter((document) =>
    !rubricIds || (rubricFilter === "" ? !rubricIds.has(document.id) : rubricIds.has(document.id)),
  ).toSorted(
    (first, second) => documentOrder.compare(first.title, second.title),
  );
  const activeId = inventory ? items.find(({ id }) => id === page.id)?.id ?? items[0]?.id : page.id;
  const title = inventory ? "Дела и опись" : "Библиотека";
  const libraryLink = searchUrl(threadId, "library");

  function close() {
    setOpen(false);
    toggle.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event) {
      if (event.key === "Escape" && !event.defaultPrevented && !settings.current?.matches(":popover-open")
        && !document.querySelector("dialog[open]")) close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  function selectItem(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (window.matchMedia(narrowScreen).matches) close();
  }

  function caseDrop(target, onDrop, disabled = false) {
    return {
      "data-case-drop": true,
      "data-drop-active": dropTarget === target,
      onDragOver(event) {
        if (disabled || !acceptsCaseDrop(event.dataTransfer)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = event.dataTransfer.types.includes("Files") ? "copy" : "move";
        setDropTarget(target);
      },
      onDragLeave(event) {
        if (!event.currentTarget.contains(event.relatedTarget)) setDropTarget(null);
      },
      onDrop(event) {
        setDropTarget(null);
        if (!acceptsCaseDrop(event.dataTransfer)) return;
        event.preventDefault();
        if (!disabled) onDrop(caseDropContents(event.dataTransfer));
      },
    };
  }

  function startDocumentDrag(event, id) {
    event.dataTransfer.setData(documentDragType, id);
    event.dataTransfer.effectAllowed = "move";
  }

  function caseLinks() {
    return (cases.data ?? []).map((item) => {
      const current = inventory && activeId === item.id;
      const expanded = expandedCases[item.id] ?? current;
      const childrenId = `drawer-case-${item.id}`;
      return (
        <li key={item.id} className="drawer-case">
          <div className="drawer-case-row" {...caseDrop(`item:${item.id}`, (contents) => onDropCase(item.id, contents),
            cases.attachments[item.id]?.pending)}>
            <button type="button" className="drawer-case-toggle" aria-expanded={expanded} aria-controls={childrenId}
              aria-label={`${expanded ? "Свернуть" : "Раскрыть"} ${item.title}`}
              onClick={() => setExpandedCases((values) => ({ ...values, [item.id]: !expanded }))}>
              <Icon name="chevron" />
            </button>
            <a className="drawer-item" href={inventoryUrl(item.id)} onClick={selectItem}
              aria-current={current ? "page" : undefined}>
              <Icon name="cases" />
              <span className="drawer-item-label"><span className="drawer-case-index">{item.index}</span>{item.title}</span>
              <span className="drawer-count" aria-label={`Документов: ${item.documents.length}`}>{item.documents.length}</span>
            </a>
          </div>
          <ul id={childrenId} className="drawer-case-documents" hidden={!expanded}>
            {item.documents.length ? item.documents.map((document) => (
              <li key={document.id}>
                <a className="drawer-item" href={documentUrl(document.id)} onClick={selectItem} draggable
                  onDragStart={(event) => startDocumentDrag(event, document.id)} onDragEnd={() => setDropTarget(null)}>
                  <Icon name="document" /><span className="drawer-item-label">{pdfLabel(document.title)}</span>
                </a>
              </li>
            )) : <li className="drawer-message">Нет файлов</li>}
          </ul>
        </li>
      );
    });
  }

  async function configureRecognition(event) {
    setSavingRecognition(true);
    setRecognitionError("");
    try {
      await recognition.configure(event.target.checked);
    } catch (error) {
      setRecognitionError(error.message);
    } finally {
      setSavingRecognition(false);
    }
  }

  return (
    <aside className="sidebar" data-open={open}>
      <nav className="sidebar-rail" aria-label="Основные разделы" data-section={railSection}>
        <button ref={toggle} type="button" className="rail-control" onClick={() => setOpen(!open)}
          aria-controls="section-drawer" aria-expanded={open}
          aria-label={open ? "Свернуть боковую панель" : "Развернуть боковую панель"}
          title={open ? "Свернуть боковую панель" : "Развернуть боковую панель"}>
          <Icon name="panel" />
        </button>
        <div className="rail-sections">
          <span className="rail-indicator" aria-hidden="true" />
          <a className="rail-control" href={searchUrl()} aria-label="Поиск" title="Поиск"
            aria-current={searching ? "true" : undefined}
            onClick={() => setOpen(!window.matchMedia(narrowScreen).matches || (searching && !open))}>
            <Icon name="search" /><span className="rail-label">Поиск</span>
          </a>
          <a className="rail-control" href={libraryLink} aria-label="Библиотека" title="Библиотека"
            aria-current={railSection === "library" ? "true" : undefined} onClick={() => setOpen(true)}>
            <Icon name="library" /><span className="rail-label">Библиотека</span>
          </a>
          <a className="rail-control" href={inventoryUrl()} aria-label="Дела и опись" title="Дела и опись"
            aria-current={inventory ? "true" : undefined} onClick={() => setOpen(true)}>
            <Icon name="cases" /><span className="rail-label">Дела и опись</span>
          </a>
          <a className="rail-control" href="#/completeness" aria-label="Проверка комплектности" title="Проверка комплектности"
            aria-current={checking ? "true" : undefined} onClick={selectItem}>
            <Icon name="completeness" /><span className="rail-label">Проверка комплектности</span>
          </a>
          <a className="rail-control" href="#/package-check" aria-label="Проверить комплект" title="Проверить комплект"
            aria-current={checkingPackage ? "page" : undefined} onClick={selectItem}>
            <Icon name="packageCheck" /><span className="rail-label">Проверить комплект</span>
          </a>
          <a className="rail-control" href="#/templates" aria-label="Создать документ" title="Создать документ"
            aria-current={creating ? "page" : undefined} onClick={selectItem}>
            <Icon name="templates" /><span className="rail-label">Создать документ</span>
          </a>
        </div>
        <button className="rail-control rail-settings" type="button" popoverTarget="sidebar-settings"
          aria-label="Настройки" title="Настройки">
          <Icon name="settings" /><span className="rail-label">Настройки</span>
        </button>
      </nav>
      <div ref={settings} className="settings-popover" id="sidebar-settings" popover="auto"
        role="region" aria-labelledby="sidebar-settings-title">
        <h2 id="sidebar-settings-title">Настройки</h2>
        <label className="permission">
          <input type="checkbox" checked={allowModel} onChange={(event) => onAllowModelChange(event.target.checked)} />
          <span>Разрешить DeepSeek для вопросов и проверки комплектности по разрешённым выдержкам</span>
        </label>
        <label className="permission">
          <input type="checkbox" checked={recognition.status?.automatic ?? false}
            disabled={!recognition.status || savingRecognition} onChange={configureRecognition} />
          <span>Автоматически распознавать PDF в фоне</span>
        </label>
        {library.data && (
          <p className="meta-label">
            С текстом: {library.data.filter((item) => item.ocr_status === "indexed").length} из {library.data.length}
            {" · Без текста после OCR: "}{library.data.filter((item) => item.ocr_status === "no_text").length}
            {" · Ошибок OCR: "}{Object.keys(recognition.status?.errors ?? {}).length}
          </p>
        )}
        {(recognitionError || recognition.connectionError) && (
          <p className="request-error" role="alert">{recognitionError || recognition.connectionError}</p>
        )}
        <RubricBatchControls documents={library.data} rubrics={rubrics} onRefresh={onRubricsRefresh} />
      </div>
      {open && <button className="drawer-backdrop" type="button" tabIndex={-1}
        aria-label="Закрыть боковую панель" onClick={close} />}
      <div className="drawer-track" inert={!open}>
        {searching ? (
          <nav className="drawer" id="section-drawer" aria-label="История чатов">
            <header className="drawer-heading">
              <details className="drawer-filter chat-filter" onKeyDown={(event) => {
                if (event.key === "Escape") { event.stopPropagation(); event.currentTarget.open = false; event.currentTarget.querySelector("summary")?.focus(); }
              }}>
                <summary aria-label="Фильтр чатов">{({ all: "Все чаты", search: "Общие чаты", documents: "Чаты документов" })[chatFilter]} <span aria-hidden="true">⌄</span></summary>
                <div className="chat-filter-panel" role="group" aria-label="Тип чатов">
                  {[ ["all", "Все чаты"], ["search", "Общие чаты"], ["documents", "Чаты документов"] ].map(([value, label]) => (
                    <button key={value} type="button" aria-pressed={chatFilter === value} onClick={(event) => {
                      setChatFilter(value); event.currentTarget.closest("details").open = false;
                    }}>{label}{chatFilter === value && <span aria-hidden="true">✓</span>}</button>
                  ))}
                </div>
              </details>
              <a className="drawer-new-chat" href={searchUrl()} onClick={selectItem} aria-label="Новый чат" title="Новый чат">
                <ChatIcon kind="new" />
              </a>
            </header>
            <HistoryLinks chats={chats} documents={library.data ?? []} threadId={threadId} onSelect={selectItem} filter={chatFilter} />
          </nav>
        ) : <nav className="drawer" id="section-drawer" aria-label={inventory ? "Список дел" : "Список документов"}>
          <header className="drawer-heading">
            <a className={inventory ? undefined : "drawer-library-title"} href={inventory ? inventoryUrl() : libraryLink}
              onClick={selectItem}>{title}</a>
            <div className="drawer-heading-actions">
            {!inventory && (
              <RubricFilter rubrics={rubrics} value={rubricFilter} onChange={onRubricFilterChange}>
                <Icon name="filter" />
              </RubricFilter>
            )}
            <button type="button" className="drawer-icon-button" aria-label="Создать дело" title="Создать дело"
              onClick={() => onCreateCase({})} {...caseDrop("new", onCreateCase)}>
              <Icon name="plus" />
            </button>
            </div>
          </header>
          <div className="drawer-list" key={title}>
            {resource.error && <p className="drawer-message" role="status">{resource.error}</p>}
            {!resource.error && !resource.data && <p className="drawer-message" role="status">Загружаю…</p>}
            {resource.data?.length === 0 && (
              <p className="drawer-message">{inventory ? "В номенклатуре пока нет дел." : "В библиотеке пока нет документов."}</p>
            )}
            {!inventory && library.data?.length > 0 && items.length === 0 && <p className="drawer-message">В этой рубрике нет документов.</p>}
            {(inventory || !!cases.data?.length) && <ul aria-label="Дела" className="drawer-cases">{caseLinks()}</ul>}
            {!inventory && cases.error && <p className="drawer-message" role="status">{cases.error}</p>}
            {!inventory && <ul aria-label="Документы">
              {items.map((item) => (
                <li key={item.id}>
                  <a className="drawer-item" onClick={selectItem} draggable
                    onDragStart={(event) => startDocumentDrag(event, item.id)}
                    onDragEnd={() => setDropTarget(null)} href={documentUrl(item.id)}
                    aria-current={activeId === item.id ? "page" : undefined}>
                    <Icon name="document" />
                    <span className="drawer-item-label">
                      {pdfLabel(item.title)}
                      <span className="drawer-document-details">
                        <span className={item.ocr_status === "indexed" ? "drawer-ocr-ready" : "drawer-ocr-unavailable"}>
                          {item.ocr_status === "indexed" ? "Текст распознан" : item.ocr_status === "no_text" ? "Текст не найден" : "Текст не распознан"}
                        </span>
                        <span>Чатов: {(chats.history.get(item.id) ?? emptyThreads).length}</span>
                      </span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>}
          </div>
        </nav>}
      </div>
    </aside>
  );
}
