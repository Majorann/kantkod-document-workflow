import React, { useEffect, useRef, useState } from "react";
import { ScenarioIcon } from "./scenario-ui.jsx";
import { readJson, sendJson } from "./ui.jsx";
import { saveScenario } from "./dokozavr-api.js";
import { scenarioColors } from "./scenario-icons.js";

export const scenarioApi = "/api/v1/scenarios";

const operationDetails = {
  consultation: ["Задайте вопрос и прикрепите документы. Для готового сценария доступен веб-поиск по открытым сведениям с отдельного разрешения.", "Поиск ответа по документам. Веб-поиск использует только отдельно разрешённый публичный вопрос.", "Ответ с цитатами и ссылками на источники."],
  search: ["Задайте вопрос или введите номер документа.", "Поиск по тексту и извлечённым данным.", "Ответ с цитатами и ссылками на источники."],
  summary: ["Прикрепите документы. Запрос может уточнить тему.", "Извлечение положений, сроков, обязательств и решений по выбранным темам.", "Сводка с цитатами и ссылками на источники."],
  package: ["Прикрепите PDF комплекта. Для сверки сроков приложите оба PDF: проект и инструкцию.", "Проверка связей, реквизитов, приложений и расхождений сроков.", "Замечания, цитаты, ссылки на страницы и пункты для ручной сверки."],
  spelling: ["Прикрепите PDF с исходным текстовым слоем.", "Локальная словарная проверка исходного текста.", "Найденные слова, предложения исправлений и страницы."],
  full_ai: ["Выберите один PDF и подтвердите передачу текста его текущей версии.", "Проверка по категориям внутри блоков и между блоками текста.", "Замечания с цитатами и сведения о покрытии проверки."],
};
const wordList = (items) => items.map((item) => item.toUpperCase()).join(", ");
const titleKey = (title) => title.trim().toLowerCase();
const iconLabels = { search: "Поиск", summary: "Сводка", package: "Комплект", spellcheck: "Орфография", scan: "ИИ-проверка", settings: "Настройки", wand: "Мастер" };
Object.assign(iconLabels, {
  folder: "Папка", archive: "Архив", clipboard: "Планшет", checklist: "Чек-лист", pen: "Перо",
  book: "Книга", bookmark: "Закладка", calendar: "Календарь", clock: "Часы", mail: "Письмо",
  people: "Люди", building: "Здание", scales: "Весы", link: "Ссылка", lock: "Замок",
  chart: "Диаграмма", table: "Таблица", globe: "Глобус", flag: "Флаг", star: "Звезда",
  bulb: "Лампочка", code: "Код", briefcase: "Портфель", tag: "Метка",
});
const colorLabels = {
  slate: "Серый", red: "Красный", orange: "Оранжевый", amber: "Янтарный", lime: "Салатовый",
  green: "Зелёный", teal: "Бирюзовый", cyan: "Голубой", blue: "Синий", indigo: "Индиго", violet: "Фиолетовый", pink: "Розовый",
};

const scenarioTemplates = [
  {
    id: "blank", label: "С чистого листа", help: "Выберите операции и форматы самостоятельно.",
    draft: { title: "", description: "", instruction: "", operations: [], formats: [], icon: "settings", color: "slate" },
  },
  {
    id: "signing", label: "Проверка перед подписанием", help: "Проверка комплекта и орфографии PDF.",
    draft: { title: "Проверка перед подписанием", description: "Проверка комплекта и орфографии проекта.",
      instruction: "", operations: [{ id: "package" }, { id: "spelling" }], formats: ["pdf"], icon: "checklist", color: "green" },
  },
  {
    id: "tasks", label: "Таблица поручений", help: "Поручения, ответственные и сроки с источниками.",
    draft: { title: "Таблица поручений", description: "Сводка поручений, ответственных и сроков.",
      instruction: "Таблица поручений", operations: [{ id: "summary", topics: ["obligations", "responsible", "deadlines"] }],
      formats: ["pdf", "docx", "xlsx", "txt", "md", "png", "jpg", "jpeg"], icon: "table", color: "teal" },
  },
  {
    id: "overview", label: "Основные положения", help: "Сводка назначения и ключевых положений документа.",
    draft: { title: "Основные положения", description: "Сводка назначения и ключевых положений документа.",
      instruction: "", operations: [{ id: "summary", topics: ["purpose", "provisions", "decisions"] }],
      formats: ["pdf", "docx", "xlsx", "txt", "md", "png", "jpg", "jpeg"], icon: "summary", color: "blue" },
  },
];

function templateAvailable(template, catalog) {
  return template.draft.operations.every(({ id }) => catalog.operations.some((item) => item.id === id && item.available));
}

function makeTemplateDraft(template, catalog) {
  const draft = template.draft;
  const supportedFormats = new Set(catalog.operations.filter(({ id }) => draft.operations.some((op) => op.id === id))
    .flatMap(({ formats }) => formats));
  return { ...draft, operations: draft.operations.map((operation) => ({ ...operation,
    ...(operation.topics && { topics: [...operation.topics] }),
  })), formats: draft.formats.filter((format) => supportedFormats.has(format)),
    icon: catalog.icons.includes(draft.icon) ? draft.icon : catalog.icons[0],
    color: catalog.colors.includes(draft.color) ? draft.color : catalog.colors[0] };
}

export function scenarioChoices(catalog, custom) {
  return [
    ...(catalog?.builtins ?? []).filter(({ id }) => id !== "consultation").map(({ id, draft }) => ({
      ...draft, id, builtin: true,
      ...(id === "search" && { title: "Поиск", description: "По прикреплённым файлам, библиотеке или открытым интернет-источникам." }),
    })),
    ...(custom ?? []),
  ];
}

export function scenarioInputIssue(scenario, documents, catalog, consent, { checkConsent = true } = {}) {
  if (!scenario || !catalog) return "Дождитесь загрузки сценария.";
  if (scenario.id === "search" && !documents.length) return "";
  const unsupported = documents.filter(({ format }) => !scenario.formats.includes(format));
  if (unsupported.length) {
    return "Формат " + wordList([...new Set(unsupported.map(({ format }) => format))])
      + " не поддерживается. Выберите через @ подходящие файлы (" + wordList(scenario.formats) + ") или уберите остальные.";
  }
  for (const { id } of scenario.operations) {
    const operation = catalog.operations.find((item) => item.id === id);
    if (!operation?.available) return operation?.unavailable_reason || "Операция сценария недоступна.";
    const count = documents.filter(({ format }) => operation.formats.includes(format)).length;
    if (count < Math.max(operation.min_documents, 1)) {
      return "Для «" + operation.title + "» прикрепите " + wordList(operation.formats) + ".";
    }
    if (count > operation.max_documents) return "Для «" + operation.title + "» выберите через @ один PDF.";
    if (operation.ai === "required" && checkConsent && !consent) return "Подтвердите передачу текста текущей версии PDF в ИИ Ассистент.";
  }
  return "";
}

function ScenarioDetails({ scenario, catalog }) {
  const operations = scenario.operations.map((operation) => ({
    ...operation, definition: catalog.operations.find(({ id }) => id === operation.id),
  }));
  const ai = operations.some(({ definition }) => definition?.ai === "required")
    ? "Для проверки текст документа передаётся ИИ Ассистенту через интернет."
    : operations.some(({ definition }) => definition?.ai === "optional")
      ? scenario.id === "search"
        ? "Поиск по файлам и библиотеке работает локально. После подтверждения публичного запроса ИИ Ассистент сам решает, нужны ли открытые источники."
        : "Работает локально. Для дополнения ответа выдержки передаются ИИ Ассистенту через интернет."
      : "Локально, без ИИ Ассистент и интернета.";
  const sections = ["Что нужно на входе", "Какие проверки выполняются", "Что будет на выходе"];
  return <div className="scenario-detail-content">
    <dl>
      {sections.map((label, index) => <React.Fragment key={label}>
        <dt>{label}</dt>
        <dd>
          {index === 0 && <p>Форматы · {wordList(scenario.formats)}</p>}
          <ul>{operations.map(({ id, definition, topics, categories }) => {
            const parameters = topics?.map((key) => catalog.topics[key]) ?? categories?.map((key) => catalog.categories[key]);
            return <li key={id}>
              {operations.length > 1 && <strong>{definition?.title ?? id}. </strong>}
              {operationDetails[id === "consultation" && !scenario.builtin ? "search" : id]?.[index]}
              {index === 1 && parameters && <small>{parameters.join(", ")}</small>}
            </li>;
          })}</ul>
        </dd>
      </React.Fragment>)}
      <dt>Подключение</dt>
      <dd>{ai}{operations.filter(({ definition }) => definition?.unavailable_reason).map(({ id, definition }) =>
        <small key={id}>{definition.unavailable_reason}</small>)}</dd>
      {scenario.instruction && <><dt>Инструкция</dt><dd className="scenario-instruction">{scenario.instruction}</dd></>}
    </dl>
  </div>;
}

function ScenarioBadge({ scenario }) {
  return <span className="scenario-choice-icon" data-color={scenario.color}
    style={{ "--scenario-color": scenarioColors[scenario.color] }}><ScenarioIcon name={scenario.icon} /></span>;
}

function ScenarioModal({ title, onClose, busy, children }) {
  const dialog = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} className="scenario-library-modal" aria-labelledby="scenario-modal-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <header>
      <h2 id="scenario-modal-title">{title}</h2>
      <button type="button" className="scenario-icon-button" aria-label="Закрыть" onClick={onClose} disabled={busy}>
        <ScenarioIcon name="close" />
      </button>
    </header>
    {children}
  </dialog>;
}

function ScenarioEditor({ draft, catalog, onChange }) {
  function toggleOperation(id) {
    const operations = draft.operations.some((operation) => operation.id === id)
      ? draft.operations.filter((operation) => operation.id !== id) : [...draft.operations, { id }];
    const definitions = catalog.operations.filter((item) => operations.some((op) => op.id === item.id));
    const supported = new Set(definitions.flatMap((item) => item.formats));
    const formats = draft.formats.filter((format) => supported.has(format));
    for (const definition of definitions) {
      const [format] = definition.formats;
      if (definition.formats.length === 1 && !formats.includes(format)) formats.push(format);
    }
    onChange({ ...draft, operations, formats });
  }

  return <>
    <label>Название<input required maxLength={100} value={draft.title}
      onChange={(event) => onChange({ ...draft, title: event.target.value })} /></label>
    <label>Описание<textarea rows={2} maxLength={500} value={draft.description}
      onChange={(event) => onChange({ ...draft, description: event.target.value })} /></label>
    <label>Инструкция<textarea rows={3} maxLength={1800} value={draft.instruction}
      onChange={(event) => onChange({ ...draft, instruction: event.target.value })} /></label>
    <p className="scenario-editor-hint">Инструкция задаёт фокус поиска и сводки; проверки выполняют выбранные операции.</p>
    <fieldset><legend>Операции</legend>
      {catalog.operations.filter(({ id }) =>
        !["consultation", "change_impact"].includes(id) || draft.operations.some((item) => item.id === id))
        .map(({ id, title, formats, available, unavailable_reason }) => {
        const operation = draft.operations.find((item) => item.id === id);
        const field = id === "summary" ? "topics" : id === "full_ai" ? "categories" : null;
        const choices = field ? catalog[field] : null;
        const values = operation && choices ? operation[field] ?? Object.keys(choices) : [];
        return <div key={id} className="scenario-editor-operation">
          <label><input type="checkbox" checked={!!operation} disabled={!operation && (!available || draft.operations.length >= 5)}
            onChange={() => toggleOperation(id)} /> {title} · {wordList(formats)}</label>
          {!available && <small>{unavailable_reason}</small>}
          {operation && choices && <fieldset><legend>{field === "topics" ? "Темы" : "Категории"}</legend>
            {Object.entries(choices).map(([key, label]) => <label key={key}>
              <input type="checkbox" checked={values.includes(key)} disabled={values.length === 1 && values.includes(key)}
                onChange={() => {
                  const next = values.includes(key) ? values.filter((value) => value !== key) : [...values, key];
                  onChange({ ...draft, operations: draft.operations.map((item) =>
                    item.id === id ? { ...item, [field]: next } : item) });
                }} /> {label}
            </label>)}
          </fieldset>}
        </div>;
      })}
    </fieldset>
    {draft.operations.length > 0 && draft.formats.length > 0 && <section className="scenario-format-preview" aria-label="Применимость операций">
      <strong>Что будет проверено</strong>
      <ul>{draft.formats.map((format) => {
        const applicable = draft.operations.map(({ id }) => catalog.operations.find((item) => item.id === id))
          .filter((item) => item?.formats.includes(format));
        const skipped = draft.operations.map(({ id }) => catalog.operations.find((item) => item.id === id))
          .filter((item) => item && !item.formats.includes(format));
        return <li key={format}><b>{format.toUpperCase()}</b>: {applicable.map(({ title }) => title).join(", ") || "нет доступных операций"}.
          {skipped.length > 0 && <> Не применяется: {skipped.map(({ title }) => title).join(", ")}.</>}</li>;
      })}</ul>
      <p>Операции выполняются отдельно. Для запуска каждой операции нужен документ подходящего формата. Непрочитанные части и спорные результаты требуют ручной сверки.</p>
    </section>}
    <fieldset><legend>Форматы</legend>
      {[...new Set(catalog.operations.flatMap(({ formats }) => formats))].map((format) => {
        const supported = draft.operations.map(({ id }) => catalog.operations.find((item) => item.id === id));
        const required = supported.some((item) => item.formats.length === 1 && item.formats[0] === format);
        return <label key={format}><input type="checkbox" checked={draft.formats.includes(format)}
          disabled={required || !supported.some((item) => item.formats.includes(format))}
          onChange={() => onChange({ ...draft, formats: draft.formats.includes(format)
            ? draft.formats.filter((item) => item !== format) : [...draft.formats, format] })} /> {format.toUpperCase()}</label>;
      })}
    </fieldset>
    <div className="scenario-editor-style">
      <fieldset><legend>Цвет</legend>
        <div className="scenario-color-palette">
          {Object.entries(scenarioColors).filter(([color]) => catalog.colors.includes(color)).map(([color, hex]) => (
            <label key={color} title={colorLabels[color]}>
              <input type="radio" name="scenario-color" aria-label={colorLabels[color]} checked={draft.color === color}
                onChange={() => onChange({ ...draft, color })} />
              <span style={{ backgroundColor: hex }} aria-hidden="true" />
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset><legend>Иконка</legend>
        <div className="scenario-icon-grid">
          {catalog.icons.map((icon) => (
            <label key={icon} title={iconLabels[icon] ?? icon}>
              <input type="radio" name="scenario-icon" aria-label={iconLabels[icon] ?? icon} checked={draft.icon === icon}
                onChange={() => onChange({ ...draft, icon })} />
              <ScenarioBadge scenario={{ icon, color: draft.color }} />
            </label>
          ))}
        </div>
      </fieldset>
    </div>
  </>;
}

export function NewScenarioForm({ catalog, names, onSaved, onCancel }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const conflict = draft && names.some((name) => titleKey(name) === titleKey(draft.title));
  const ready = Boolean(draft && draft.title.trim() && draft.operations.length && draft.formats.length && !conflict);

  async function save(event) {
    event.preventDefault();
    if (busy || !ready) return;
    setBusy(true);
    setError("");
    try {
      const record = await saveScenario({ ...draft, title: draft.title.trim() });
      await onSaved(record);
    } catch (failure) {
      setError(failure.message);
    } finally { setBusy(false); }
  }

  return <form className="scenario-library-form" onSubmit={save}>
    <fieldset disabled={busy}>
      {!draft ? <section className="scenario-template-list" aria-label="Выбор основы сценария">
        <p>Выберите основу. После этого можно изменить название, операции и форматы.</p>
        {scenarioTemplates.map((template) => <button key={template.id} type="button"
          disabled={!templateAvailable(template, catalog)} onClick={() => setDraft(makeTemplateDraft(template, catalog))}>
          <strong>{template.label}</strong><span>{template.help}</span>
          {!templateAvailable(template, catalog) && <small>Одна из операций сейчас недоступна.</small>}
        </button>)}
      </section> : <ScenarioEditor draft={draft} catalog={catalog} onChange={setDraft} />}
      {conflict && <p role="status">Сценарий с таким названием уже есть.</p>}
    </fieldset>
    {error && <p role="alert">{error}</p>}
    <footer>
      <button type="button" className="scenario-library-button" onClick={onCancel} disabled={busy}>Отмена</button>
      {draft && <button type="submit" className="scenario-library-button primary" disabled={!ready || busy}>
        {busy ? "Сохраняю…" : "Сохранить сценарий"}
      </button>}
    </footer>
  </form>;
}

export function ScenarioLibrary({ active, catalog, custom, choices, onUse }) {
  const [section, setSection] = useState("ready");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState(null);
  const [creating, setCreating] = useState(false);
  const [preview, setPreview] = useState(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const fileInput = useRef(null);
  const definitions = catalog.data;
  const filtered = choices.filter((item) => !!item.builtin === (section === "ready")
    && titleKey(item.title).includes(titleKey(query)));
  const existingName = (value, except) => choices.some((item) => item.id !== except && titleKey(item.title) === titleKey(value));
  const nameConflict = preview && (existingName(title) || (preview.name_conflict && titleKey(title) === titleKey(preview.transfer.scenario.title)));
  const closeModal = () => { setEditor(null); setPreview(null); setError(""); };

  function showSaved(record) {
    custom.setData((current) => [...(current ?? []).filter(({ id }) => id !== record.id), record]);
    setCreating(false);
    setQuery("");
    setSection("mine");
    setStatus("Сценарий «" + record.title + "» сохранён.");
  }

  function changeSection(next) {
    setSection(next);
    setError("");
    setStatus("");
  }

  function edit(scenario) {
    const { id, builtin, title: name, description, instruction, operations, formats, icon, color } = scenario;
    setError("");
    setEditor({ id: builtin ? null : id, draft: {
      title: builtin ? name.slice(0, 92) + " (копия)" : name, description, instruction, operations, formats, icon, color,
    } });
  }

  async function exportScenario(scenario) {
    setError("");
    setStatus("");
    try {
      const transfer = await readJson(scenarioApi + "/custom/" + scenario.id + "/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(transfer, null, 2) + "\n"], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = scenario.title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_") + ".json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (failure) { setError(failure.message); }
  }

  async function previewFile(file) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      if (file.size > 64 * 1024) throw new Error("Размер JSON должен быть не больше 64 КБ.");
      const text = await file.text();
      let transfer;
      try { transfer = JSON.parse(text); }
      catch { throw new Error("Не удалось прочитать JSON сценария."); }
      const result = await sendJson(scenarioApi + "/custom/import/preview", "POST", transfer);
      setTitle(result.transfer.scenario.title);
      setPreview(result);
    } catch (failure) { setError(failure.message === "Сервис временно недоступен."
      ? "Не удалось проверить файл. Проверьте поля и версию JSON или повторите попытку." : failure.message); }
    finally { setBusy(false); }
  }

  async function save(event) {
    event.preventDefault();
    const draft = editor?.draft;
    if (busy || (preview && (nameConflict || !title.trim())) ||
        (draft && (existingName(draft.title, editor.id) || !draft.title.trim() || !draft.operations.length || !draft.formats.length))) return;
    setBusy(true);
    setError("");
    try {
      const path = preview ? "/custom/import" : editor.id ? "/custom/" + editor.id : "/custom";
      const record = await sendJson(scenarioApi + path, editor?.id ? "PUT" : "POST", preview
        ? { ...preview.transfer, scenario: { ...preview.transfer.scenario, title } } : draft);
      closeModal();
      showSaved(record);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <main className="scenario-library">
    <h1>Библиотека сценариев</h1>
    <div className="scenario-library-bar">
      <nav aria-label="Разделы библиотеки">
        <button type="button" aria-pressed={section === "ready"} onClick={() => changeSection("ready")}>Готовые</button>
        <button type="button" aria-pressed={section === "mine"} onClick={() => changeSection("mine")}>Мои</button>
      </nav>
      <input type="search" aria-label="Найти сценарий" placeholder="Поиск по названию" value={query} onChange={(event) => setQuery(event.target.value)} />
      <button type="button" className="scenario-library-button primary" aria-haspopup="dialog"
        disabled={!definitions || !custom.data || busy} onClick={() => setCreating(true)}>Создать сценарий</button>
    </div>
    <section aria-label={section === "ready" ? "Готовые сценарии" : "Мои сценарии"}>
      {section === "mine" && <div className="scenario-library-tools">
        <input ref={fileInput} type="file" accept=".json,application/json" hidden aria-label="JSON сценария"
          onChange={(event) => {
            const [file] = event.target.files;
            event.target.value = "";
            if (file && !busy) previewFile(file);
          }} />
        <button type="button" className="scenario-library-button" disabled={!definitions || !custom.data || busy}
          onClick={() => fileInput.current?.click()}>{busy && !preview && !editor ? "Проверяю файл…" : "Импортировать"}</button>
      </div>}
      {status && <p role="status">{status}</p>}
      {error && !preview && !editor && <p className="scenario-error" role="alert">{error}</p>}
      {catalog.error && <p role="alert">{catalog.error} <button type="button" onClick={catalog.retry}>Повторить</button></p>}
      {section === "mine" && custom.error && <p role="alert">{custom.error} <button type="button" onClick={custom.retry}>Повторить</button></p>}
      {definitions && <div className="scenario-library-list">
        {filtered.map((scenario) => <article key={scenario.id}>
          <div className="scenario-card-top">
            <ScenarioBadge scenario={scenario} />
            <div className="scenario-card-heading">
              <h2>{scenario.title}</h2>
              <p>{scenario.description || scenario.operations.map(({ id }) =>
                definitions.operations.find((operation) => operation.id === id)?.title).join(", ")}</p>
            </div>
            <button type="button" className="scenario-library-button primary" onClick={() => onUse(scenario.id)}>
              Использовать в чате
            </button>
          </div>
          <div className="scenario-card-actions">
            {scenario.builtin
              ? <button type="button" className="scenario-library-link" disabled={!custom.data} onClick={() => edit(scenario)}>Скопировать в «Мои»</button>
              : <details className="scenario-card-menu"><summary>Действия</summary>
                <div>
                  <button type="button" onClick={(event) => { event.currentTarget.closest("details").open = false; edit(scenario); }}>Настроить</button>
                  <button type="button" onClick={(event) => { event.currentTarget.closest("details").open = false; exportScenario(scenario); }}>Экспортировать</button>
                </div>
              </details>}
            <details className="scenario-card-details"><summary>Подробнее</summary>
              <ScenarioDetails scenario={scenario} catalog={definitions} />
            </details>
          </div>
        </article>)}
        {!filtered.length && (section === "ready" || custom.data) && <p>{query ? "Сценарии не найдены." : "Здесь появятся ваши сценарии."}</p>}
      </div>}
      {(!definitions && !catalog.error || section === "mine" && !custom.data && !custom.error) && <p role="status">Загружаю сценарии…</p>}
    </section>
    {active && creating && definitions && <ScenarioModal title="Создать сценарий" onClose={() => setCreating(false)}>
      <NewScenarioForm catalog={definitions} names={choices.map(({ title }) => title)}
        onSaved={showSaved} onCancel={() => setCreating(false)} />
    </ScenarioModal>}
    {active && (preview || editor) && <ScenarioModal title={preview ? "Предпросмотр импорта" : editor.id ? "Настроить сценарий" : "Копия сценария"}
      busy={busy} onClose={closeModal}>
      <form className="scenario-library-form" onSubmit={save}>
        <fieldset disabled={busy}>
          {preview ? <>
            <label>Название<input required maxLength={100} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            {nameConflict && <p className="scenario-error" role="status">Сценарий с таким названием уже есть. Укажите другое название.</p>}
            <div className="scenario-import-description"><ScenarioBadge scenario={preview.transfer.scenario} />
              <p>{preview.transfer.scenario.description}</p>
            </div>
            <ScenarioDetails scenario={preview.transfer.scenario} catalog={definitions} />
          </> : <>
            <ScenarioEditor draft={editor.draft} catalog={definitions} onChange={(draft) => setEditor({ ...editor, draft })} />
            {existingName(editor.draft.title, editor.id) && <p className="scenario-error" role="status">Укажите другое название.</p>}
            {(!editor.draft.operations.length || !editor.draft.formats.length) && <p role="status">Выберите проверки и форматы.</p>}
          </>}
        </fieldset>
        {error && <p className="scenario-error" role="alert">{error}</p>}
        <footer>
          <button type="button" className="scenario-library-button" onClick={closeModal} disabled={busy}>Отмена</button>
          <button type="submit" className="scenario-library-button primary" disabled={busy || !!nameConflict
            || (preview ? !title.trim() : existingName(editor.draft.title, editor.id) || !editor.draft.title.trim()
              || !editor.draft.operations.length || !editor.draft.formats.length)}>
            {preview ? "Подтвердить импорт" : "Сохранить"}
          </button>
        </footer>
      </form>
    </ScenarioModal>}
  </main>;
}
