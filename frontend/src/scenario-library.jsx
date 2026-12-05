import React, { useEffect, useRef, useState } from "react";
import { ScenarioIcon } from "./scenario-ui.jsx";
import { readJson, sendJson } from "./ui.jsx";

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
const colorLabels = { blue: "Синий", teal: "Бирюзовый", green: "Зелёный", amber: "Янтарный", violet: "Фиолетовый", slate: "Серый" };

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
    if (operation.ai === "required" && checkConsent && !consent) return "Подтвердите передачу текста текущей версии PDF в DeepSeek.";
  }
  return "";
}

function ScenarioDetails({ scenario, catalog }) {
  const operations = scenario.operations.map((operation) => ({
    ...operation, definition: catalog.operations.find(({ id }) => id === operation.id),
  }));
  const ai = operations.some(({ definition }) => definition?.ai === "required")
    ? "Требуются DeepSeek и интернет. Передача текста требует отдельного согласия."
    : operations.some(({ definition }) => definition?.ai === "optional")
      ? scenario.id === "search"
        ? "Поиск по файлам и библиотеке работает локально. Кнопка «Искать в интернете» запрашивает подтверждение публичного вопроса."
        : "Работает локально. DeepSeek и интернет нужны только для дополнения ответа с отдельного согласия."
      : "Локально, без DeepSeek и интернета.";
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
  return <span className="scenario-choice-icon" data-color={scenario.color}><ScenarioIcon name={scenario.icon} /></span>;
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
    <fieldset><legend>Проверки</legend>
      {catalog.operations.filter(({ id }) => id !== "consultation" || draft.operations.some((item) => item.id === id))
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
    <fieldset><legend>Форматы</legend>
      {["pdf", "docx", "xlsx"].map((format) => {
        const supported = draft.operations.map(({ id }) => catalog.operations.find((item) => item.id === id));
        const required = supported.some((item) => item.formats.length === 1 && item.formats[0] === format);
        return <label key={format}><input type="checkbox" checked={draft.formats.includes(format)}
          disabled={required || !supported.some((item) => item.formats.includes(format))}
          onChange={() => onChange({ ...draft, formats: draft.formats.includes(format)
            ? draft.formats.filter((item) => item !== format) : [...draft.formats, format] })} /> {format.toUpperCase()}</label>;
      })}
    </fieldset>
    <div className="scenario-editor-style">
      <label>Иконка<select value={draft.icon} onChange={(event) => onChange({ ...draft, icon: event.target.value })}>
        {catalog.icons.map((icon) => <option key={icon} value={icon}>{iconLabels[icon]}</option>)}
      </select></label>
      <label>Цвет<select value={draft.color} onChange={(event) => onChange({ ...draft, color: event.target.value })}>
        {catalog.colors.map((color) => <option key={color} value={color}>{colorLabels[color]}</option>)}
      </select></label>
    </div>
  </>;
}

export function ScenarioLibrary({ active, catalog, custom, choices, onUse }) {
  const [section, setSection] = useState("ready");
  const [query, setQuery] = useState("");
  const [editor, setEditor] = useState(null);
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
      custom.setData((current) => [...(current ?? []).filter(({ id }) => id !== record.id), record]);
      closeModal();
      setQuery("");
      setSection("mine");
      setStatus("Сценарий «" + record.title + "» сохранён.");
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
        {!filtered.length && (section === "ready" || custom.data) && <p>{query ? "Сценарии не найдены." : "Здесь появятся скопированные и импортированные сценарии."}</p>}
      </div>}
      {(!definitions && !catalog.error || section === "mine" && !custom.data && !custom.error) && <p role="status">Загружаю сценарии…</p>}
    </section>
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
