import React, { useEffect, useRef, useState } from "react";
import { DocumentStatus } from "./document-status.jsx";
import { documentUrl, inventoryUrl, pdfLabel, SearchForm } from "./ui.jsx";

const narrowScreen = "(max-width: 760px)";
const documentOrder = new Intl.Collator("ru", { numeric: true, sensitivity: "base" });
const icons = {
  panel: "M4 5h16v14H4zM10 5v14",
  library: "M4 5h4v14H4zM10 5h4v14h-4zM16 6l3-1 4 13-3 1z",
  cases: "M3 8V5h6l2 3h10v11H3zM8 13h8m-8 3h5",
  document: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6",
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

export function Sidebar({ page, library, cases, searchPending, onSearch, onClearSearch, allowModel, onAllowModelChange, recognition }) {
  const [open, setOpen] = useState(() => !window.matchMedia(narrowScreen).matches);
  const [savingRecognition, setSavingRecognition] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const toggle = useRef(null);
  const settings = useRef(null);
  const inventory = page.section === "cases";
  const resource = inventory ? cases : library;
  const items = inventory ? cases.data ?? [] : (library.data ?? []).toSorted(
    (first, second) => documentOrder.compare(first.title, second.title),
  );
  const activeId = inventory ? items.find(({ id }) => id === page.id)?.id ?? items[0]?.id : page.id;
  const title = inventory ? "Дела и опись" : "Библиотека";

  function close() {
    setOpen(false);
    toggle.current?.focus();
  }

  useEffect(() => {
    if (!open) return;
    function onKeyDown(event) {
      if (event.key === "Escape" && !event.defaultPrevented && !settings.current?.matches(":popover-open")) close();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

  function selectItem(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    if (window.matchMedia(narrowScreen).matches) close();
  }

  function submitSearch(question) {
    if (window.matchMedia(narrowScreen).matches) close();
    onSearch(question);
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
      <nav className="sidebar-rail" aria-label="Основные разделы">
        <button ref={toggle} type="button" className="rail-control" onClick={() => setOpen(!open)}
          aria-controls="section-drawer" aria-expanded={open}
          aria-label={open ? "Свернуть боковую панель" : "Развернуть боковую панель"}
          title={open ? "Свернуть боковую панель" : "Развернуть боковую панель"}>
          <Icon name="panel" />
        </button>
        <a className="rail-control" href="#/" aria-label="Библиотека" title="Библиотека"
          aria-current={!inventory ? "true" : undefined} onClick={() => setOpen(true)}>
          <Icon name="library" />
        </a>
        <a className="rail-control" href={inventoryUrl()} aria-label="Дела и опись" title="Дела и опись"
          aria-current={inventory ? "true" : undefined} onClick={() => setOpen(true)}>
          <Icon name="cases" />
        </a>
        <button className="rail-control rail-settings" type="button" popoverTarget="sidebar-settings"
          aria-label="Настройки" title="Настройки">
          <Icon name="settings" />
        </button>
      </nav>
      <div ref={settings} className="settings-popover" id="sidebar-settings" popover="auto"
        role="region" aria-labelledby="sidebar-settings-title">
        <h2 id="sidebar-settings-title">Настройки</h2>
        <label className="permission">
          <input type="checkbox" checked={allowModel} onChange={(event) => onAllowModelChange(event.target.checked)} />
          <span>Разрешить отправку вопроса и разрешённых выдержек в DeepSeek</span>
        </label>
        <label className="permission">
          <input type="checkbox" checked={recognition.status?.automatic ?? false}
            disabled={!recognition.status || savingRecognition} onChange={configureRecognition} />
          <span>Автоматически распознавать PDF в фоне</span>
        </label>
        {(recognitionError || recognition.connectionError) && (
          <p className="request-error" role="alert">{recognitionError || recognition.connectionError}</p>
        )}
      </div>
      {open && <button className="drawer-backdrop" type="button" tabIndex={-1}
        aria-label="Закрыть боковую панель" onClick={close} />}
      <div className="drawer-track" inert={!open}>
        <nav className="drawer" id="section-drawer" aria-label={inventory ? "Список дел" : "Список документов"}>
          <header className="drawer-heading">
            <a href={inventory ? inventoryUrl() : "#/"} onClick={selectItem}>{title}</a>
          </header>
          <div className="drawer-search" hidden={inventory}>
            <SearchForm id="library-query" label="Поиск по библиотеке" placeholder="Название, номер или вопрос"
              action="Найти" compact pending={searchPending} onSearch={submitSearch} onClear={onClearSearch} />
          </div>
          <div className="drawer-list" key={title}>
            {resource.error && <p className="drawer-message" role="status">{resource.error}</p>}
            {!resource.error && !resource.data && <p className="drawer-message" role="status">Загружаю…</p>}
            {resource.data?.length === 0 && (
              <p className="drawer-message">{inventory ? "В номенклатуре пока нет дел." : "В библиотеке пока нет документов."}</p>
            )}
            <ul>
              {items.map((item) => (
                <li key={item.id}>
                  <a className="drawer-item" onClick={selectItem}
                    href={inventory ? inventoryUrl(item.id) : documentUrl(item.id)}
                    aria-current={activeId === item.id ? "page" : undefined}>
                    <Icon name={inventory ? "cases" : "document"} />
                    <span className="drawer-item-label">
                      {inventory && <span className="drawer-case-index">{item.index}</span>}
                      {inventory ? item.title : pdfLabel(item.title)}
                    </span>
                    {inventory && <span className="drawer-count" aria-label={`Документов: ${item.documents.length}`}>
                      {item.documents.length}
                    </span>}
                    {!inventory && <DocumentStatus document={item} compact />}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        </nav>
      </div>
    </aside>
  );
}
