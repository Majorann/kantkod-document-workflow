import React, { useEffect, useRef, useState } from "react";
import { readJson, searchLibrary, sendJson, useResource } from "./ui.jsx";
import { finalStates, ScenarioIcon, ScenarioReply } from "./scenario-ui.jsx";
import { scenarioApi as api, scenarioChoices, scenarioInputIssue, ScenarioLibrary } from "./scenario-library.jsx";
import { impactRoles, tasksPrompt } from "./scenario-fields.js";
import { runScenario } from "./dokozavr-api.js";
import { approveSearchModel, librarySourcesRequest, searchModelIssue } from "./scenario-assisted-search.js";
import { confirmPublicSearch, publicSearchRequest } from "./scenario-web-search.js";
import "./scenario-workspace.css";
import "./scenario-library.css";
const maxAttachments = 20;
const defaultTitle = "Поиск";
const fileLabel = ({ title, format }) => title.toLowerCase().endsWith(`.${format}`) ? title : `${title}.${format}`;
function attachmentLabel(doc, documents) {
  const name = fileLabel(doc);
  const copies = documents.filter((candidate) => fileLabel(candidate) === name);
  return copies.length > 1 ? `${name} · ${copies.findIndex(({ id }) => id === doc.id) + 1}` : name;
}
const mergeDocs = (current, added) => [...new Map([...current, ...added].map((doc) => [doc.id, doc])).values()];
const localScope = (documents, mentionIds) => mentionIds.length ? documents.filter((doc) => mentionIds.includes(doc.id)) : documents;
const selectedPdf = (documents, mentionIds) => {
  const PDFs = localScope(documents, mentionIds).filter(({ format }) => format === "pdf");
  return PDFs.length === 1 && PDFs[0].version ? PDFs[0] : null;
};

function ocrState(doc, cards, service) {
  if (doc.format !== "pdf" || !doc.version) return null;
  const job = service.forDocument(doc.id);
  if (job.active) return { waiting: true, label: "Распознаю PDF…" };
  if (job.pending || job.queued) return { waiting: true, label: "PDF в очереди на распознавание" };
  const card = cards.get(doc.id);
  if (job.error) return { retry: true, label: "Не удалось распознать PDF", detail: job.error };
  if (card?.ocr_status === "indexed") return { label: "Текст распознан" };
  if (card?.ocr_status === "no_text") return { retry: true, label: "OCR не нашёл текст" };
  if (service.connectionError) return { retry: true, label: "Сервис распознавания недоступен", detail: service.connectionError };
  return { waiting: true, label: "Подготавливаю PDF к распознаванию…" };
}

const queryHints = {
  search: ["Введите номер документа или вопрос…", ""],
  summary: ["О чём документ? Выдели сроки и ответственных…", "Оставьте поле пустым для общего обзора. Текст запроса задаёт акцент, например «Что меняется?»."],
  package: ["Проверка комплекта может идти без вопроса", "Проверка запускается по локальным правилам."],
  change_impact: ["", "Выберите три PDF. Сценарий проверяет срок ответа на первичное обращение."],
  spelling: ["Орфографию можно проверить без вопроса", "Проверка запускается по локальному словарю."],
  full_ai: ["На что обратить особое внимание?", "Без запроса проверяются все категории сценария."],
};
function ScopeComposer({ documents, mentionIds, draft, setDraft, menu, setMenu, editor, busy, adding, canSubmit,
  library, attachFiles, attachLibrary, remove, toggleMention, onSubmit, fullPdf, consent, setConsent, notice,
  scenario, scenarios, onPickScenario, onClearScenario, hints, ocr, retryOcr, summaryFormat, setSummaryFormat,
  onWebSearch, webAvailable, impact, setImpact }) {
  const [bookQuery, setBookQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [optionIndex, setOptionIndex] = useState(0);
  const fileInput = useRef(null);
  const activeToken = useRef(null);
  const suggesting = menu === "mention" || menu === "scenario";
  const options = menu === "scenario"
    ? scenarios.filter(({ title }) => title.toLowerCase().includes(filter.toLowerCase()))
    : documents.filter((doc) => fileLabel(doc).toLowerCase().includes(filter.toLowerCase()));
  const libraryOptions = (library.data ?? []).filter((doc) => !documents.some(({ id }) => id === doc.id)
    && doc.title.toLowerCase().includes(bookQuery.toLowerCase())).slice(0, 20);

  function updateSuggestions({ value, selectionStart }) {
    const match = /(?:^|\s)([$@])([^$@\n]*)$/.exec(value.slice(0, selectionStart));
    if (match) {
      activeToken.current = { start: selectionStart - match[2].length - 1, end: selectionStart };
      setFilter(match[2].trim());
      setOptionIndex(0);
      setMenu(match[1] === "$" ? "scenario" : "mention");
    } else if (suggesting) {
      activeToken.current = null;
      setMenu(null);
    }
  }

  function pickOption(item) {
    let caret = editor.current?.selectionStart;
    if (activeToken.current) {
      const { start, end } = activeToken.current;
      setDraft(draft.slice(0, start) + draft.slice(end));
      caret = start;
    }
    activeToken.current = null;
    if (menu === "scenario") onPickScenario(item.id);
    else toggleMention(item.id);
    setMenu(null);
    window.requestAnimationFrame(() => {
      editor.current?.focus();
      if (caret != null) editor.current?.setSelectionRange(caret, caret);
    });
  }

  function handleKey(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && menu) {
      event.preventDefault();
      editor.current?.focus();
      setMenu(null);
    } else if (suggesting && options.length && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setOptionIndex((index) => (index + direction + options.length) % options.length);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (suggesting) {
        if (options[optionIndex]) pickOption(options[optionIndex]);
      } else {
        event.currentTarget.form.requestSubmit();
      }
    }
  }

  return (
    <form className={impact ? "scenario-composer scenario-impact-composer" : "scenario-composer"} onSubmit={(event) => {
      event.preventDefault();
      if (canSubmit) onSubmit();
    }} onDragOver={(event) => {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    }} onDrop={(event) => {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      if (!busy && !adding) attachFiles([...event.dataTransfer.files]);
    }}>
      {notice && <p className="scenario-error" role="status">{notice}</p>}
      <div className="scenario-inputbox">
        {scenario && <div className="scenario-composer-tags">
          <span className="scenario-mode-tag" aria-label="Выбранный сценарий">
            <ScenarioIcon name={scenario.icon} />{"$" + scenario.title}
            <button type="button" aria-label="Убрать сценарий" disabled={busy} onClick={onClearScenario}>
              <ScenarioIcon name="close" />
            </button>
          </span>
        </div>}
        {documents.length > 0 && (
          <ul className="scenario-attached" aria-label="Прикреплённые документы">
            {documents.map((doc) => (
              <li key={doc.id} data-mentioned={mentionIds.includes(doc.id)}>
                <span title={[fileLabel(doc), doc.reason].filter(Boolean).join(" — ")}>
                  <ScenarioIcon name={mentionIds.includes(doc.id) ? "at" : "file"} />{attachmentLabel(doc, documents)}
                </span>
                <button type="button" disabled={busy || adding} aria-label={`Убрать ${fileLabel(doc)}`}
                  onClick={() => remove(doc.id)}><ScenarioIcon name="close" /></button>
              </li>
            ))}
          </ul>
        )}
        {ocr.length > 0 && <div className="scenario-ocr" aria-live="polite">
          {ocr.map(({ id, title, label, retry, detail }) => (
            <small key={id} title={detail || undefined}>
              {title} · {label}
              {retry && <button type="button" disabled={busy} onClick={() => retryOcr(id)}>Повторить OCR</button>}
            </small>
          ))}
        </div>}
        {summaryFormat && <div className="scenario-summary-format">
          <label>Формат сводки
            <select value={summaryFormat} disabled={busy} onChange={(event) => setSummaryFormat(event.target.value)}>
              <option value="paragraph">Абзац</option>
              <option value="tasks">Таблица поручений</option>
            </select>
          </label>
          {summaryFormat === "tasks" && <p>{tasksPrompt}</p>}
        </div>}
        {impact && <div className="scenario-summary-format scenario-impact-roles">
          {impactRoles.map(([key, label]) => (
            <label key={key}>{label}
              <select value={impact[key] ?? ""} disabled={busy || adding}
                onChange={(event) => {
                  const id = event.target.value;
                  setImpact((current) => ({ ...current, [key]: id }));
                }}>
                <option value="">Выберите PDF</option>
                {documents.filter(({ format }) => format === "pdf").map((doc) => (
                  <option key={doc.id} value={doc.id}
                    disabled={impactRoles.some(([role]) => role !== key && impact[role] === doc.id)}>
                    {attachmentLabel(doc, documents)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>}
        {fullPdf && (
          <label className="scenario-consent">
            <input type="checkbox" checked={consent?.id === fullPdf.id && consent.version === fullPdf.version}
              disabled={busy} onChange={(event) => setConsent(event.target.checked ? fullPdf : null)} />
            Разрешаю отправить доступный текст этой версии файла «{fileLabel(fullPdf)}» в DeepSeek
          </label>
        )}
        <div className="scenario-inputrow">
          {!impact && <textarea ref={editor} rows={1} maxLength={4000} value={draft} aria-label="Вопрос или запрос"
            placeholder={documents.length || scenario ? hints[0] : "Прикрепите файл, задайте вопрос или введите $…"}
            onChange={(event) => {
              setDraft(event.currentTarget.value);
              updateSuggestions(event.currentTarget);
            }} onClick={(event) => updateSuggestions(event.currentTarget)} onKeyDown={handleKey} aria-autocomplete="list"
            aria-controls={suggesting ? "scenario-suggestions" : undefined}
            aria-activedescendant={suggesting && options[optionIndex] ? "scenario-option-" + optionIndex : undefined} />}
          <div className="scenario-input-actions">
            <input type="file" ref={fileInput} hidden accept=".pdf,.docx,.xlsx" multiple aria-label="Загрузить PDF, DOCX или XLSX"
              onChange={(event) => {
                const files = [...event.target.files];
                event.target.value = "";
                if (files.length && !busy && !adding) attachFiles(files);
              }} />
            <button type="button" className="scenario-icon-button" disabled={adding || busy} aria-label="Прикрепить файл"
              title="Прикрепить файл" aria-expanded={menu === "attach"} onClick={() => setMenu(menu === "attach" ? null : "attach")}>
              <ScenarioIcon name="plus" />
            </button>
            {!impact && <button type="button" className="scenario-icon-button" disabled={!documents.length || busy}
              aria-label="Упомянуть документ" title="Упомянуть документ" aria-expanded={menu === "mention"} onClick={() => {
                activeToken.current = null;
                setFilter("");
                setOptionIndex(0);
                setMenu(menu === "mention" ? null : "mention");
                editor.current?.focus();
              }}><ScenarioIcon name="at" /></button>}
            {impact ? (
              <button type="submit" className="scenario-send scenario-impact-submit" disabled={!canSubmit}>
                Проверить изменение
              </button>
            ) : (
              <button type="submit" className="scenario-icon-button scenario-send" disabled={!canSubmit}
                aria-label="Отправить" title="Отправить"><ScenarioIcon name="send" /></button>
            )}
          </div>
        </div>
        {onWebSearch && <button type="button" className="scenario-web-action" disabled={busy || adding || !webAvailable}
          title={webAvailable ? undefined : "Веб-поиск DeepSeek недоступен"} onClick={() => onWebSearch()}>
          Искать в интернете
        </button>}
        {hints[1] && <small className="scenario-query-hint">{hints[1]}</small>}
        {menu === "attach" && (
          <div className="scenario-popover" onKeyDown={(event) => {
            if (event.key === "Escape") { setMenu(null); editor.current?.focus(); }
          }}>
            <button type="button" className="scenario-upload-option" onClick={() => fileInput.current?.click()}>
              <ScenarioIcon name="plus" /> Загрузить PDF, DOCX или XLSX
            </button>
            <label htmlFor="scenario-existing">Ранее загруженные PDF</label>
            <input id="scenario-existing" value={bookQuery} placeholder="Фильтр по названию"
              onChange={(event) => setBookQuery(event.target.value)} />
            <div className="scenario-popover-options">
              {libraryOptions.map((doc) => <button type="button" key={doc.id} disabled={adding}
                onClick={() => attachLibrary(doc.id)}><ScenarioIcon name="file" />{doc.title}</button>)}
              {!libraryOptions.length && <p>{library.error || (library.data ? "Нет подходящих файлов." : "Загружаю библиотеку…")}</p>}
            </div>
          </div>
        )}
        {suggesting && (
          <div className="scenario-popover">
            <strong>{menu === "scenario" ? "Выбрать сценарий" : "Упомянуть прикреплённый документ"}</strong>
            <ul id="scenario-suggestions" className="scenario-popover-options" role="listbox"
              aria-label={menu === "scenario" ? "Сценарии" : "Прикреплённые документы"}>
              {options.map((item, index) => (
                <li key={item.id} role="option" aria-selected={index === optionIndex} id={"scenario-option-" + index}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => pickOption(item)}>
                  {menu === "scenario" ? <>
                    <ScenarioIcon name={item.icon} />{item.title}<small>{item.builtin ? "Готовый" : "Мой"}</small>
                  </> : <>
                    <ScenarioIcon name="at" />{attachmentLabel(item, documents)}{mentionIds.includes(item.id) ? " · выбран" : ""}
                  </>}
                </li>
              ))}
            </ul>
            {!options.length && <p role="status">{menu === "scenario" ? "Сценарии не найдены." : "Среди прикреплённых файлов совпадений нет."}</p>}
          </div>
        )}
      </div>
      {(adding || mentionIds.length > 0) && <small className="scenario-scope-hint">
        {adding ? "Прикрепляю документы…" : `Область запроса · ${mentionIds.length} из ${documents.length} файлов`}
      </small>}
    </form>
  );
}

const libraryHash = "#/scenarios";

export function ScenarioWorkspace({ library, recognition }) {
  const catalog = useResource(api + "/catalog");
  const custom = useResource(api + "/custom");
  const [libraryOpen, setLibraryOpen] = useState(() => window.location.hash === libraryHash);
  const [documents, setDocuments] = useState([]);
  const [mentionIds, setMentionIds] = useState([]);
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState("search");
  const [summaryFormat, setSummaryFormat] = useState("paragraph");
  const [impact, setImpact] = useState({});
  const [explicitScenario, setExplicitScenario] = useState(false);
  const [consent, setConsent] = useState(null);
  const [turns, setTurns] = useState([]);
  const [menu, setMenu] = useState(null);
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const editor = useRef(null);
  const focusChat = useRef(false);
  const latest = useRef(null);
  const inFlight = useRef(false);
  const attaching = useRef(false);
  const ocrStarted = useRef(new Set());
  const [lastTurn] = turns.slice(-1);
  const pending = lastTurn && !lastTurn.error && (!lastTurn.run || !finalStates.has(lastTurn.run.state));
  const runId = pending && !lastTurn.managed ? lastTurn.run?.id : null;
  const turnId = lastTurn?.id;
  const busy = starting || !!pending;
  const scenarios = scenarioChoices(catalog.data, custom.data);
  const configuration = scenarios.find(({ id }) => id === selected);
  const hasFullReview = configuration?.operations.some(({ id }) => id === "full_ai");
  const isImpact = selected === "change_impact";
  const impactIds = impactRoles.map(([key]) => impact[key]);
  const impactReady = new Set(impactIds).size === impactRoles.length
    && impactIds.every((id) => documents.some((doc) => doc.id === id && doc.format === "pdf"));
  const cards = new Map((library.data ?? []).map((card) => [card.id, card]));
  const scopedOcr = (isImpact ? documents.filter(({ id }) => impactIds.includes(id)) : localScope(documents, mentionIds))
    .some((doc) => ocrState(doc, cards, recognition)?.waiting);
  const ocrBlocksRun = scopedOcr && configuration?.operations.some(({ id }) => id !== "spelling");
  const pdfIds = documents.filter(({ format }) => format === "pdf").map(({ id }) => id).join(",");
  const ocrRevision = recognition.status?.revision;
  const fullPdf = hasFullReview && !scopedOcr ? selectedPdf(documents, mentionIds) : null;
  const consentCurrent = fullPdf && consent?.id === fullPdf.id && consent.version === fullPdf.version;
  const scopedDocuments = isImpact ? documents.filter(({ id }) => impactIds.includes(id)) : localScope(documents, mentionIds);
  const inputIssue = selected === "search" && !documents.length && draft.trim().length > 400
    ? "Для поиска по библиотеке сократите запрос до 400 символов."
    : scenarioInputIssue(configuration, scopedDocuments, catalog.data, consentCurrent, { checkConsent: !scopedOcr });
  const unbound = /(?:^|\s)[$@]/.test(draft);
  const canSubmit = !busy && !adding && !ocrBlocksRun && !inputIssue && !unbound
    && (selected !== "search" || !!draft.trim()) && (!isImpact || impactReady);

  useEffect(() => {
    function readRoute() {
      setLibraryOpen(window.location.hash === libraryHash);
      setMenu(null);
    }
    window.addEventListener("hashchange", readRoute);
    return () => window.removeEventListener("hashchange", readRoute);
  }, []);

  useEffect(() => {
    if (!libraryOpen && focusChat.current) {
      focusChat.current = false;
      editor.current?.focus();
    }
  }, [libraryOpen]);

  function pickScenario(id) {
    setSelected(id);
    setSummaryFormat("paragraph");
    setExplicitScenario(true);
    setConsent(null);
    setMenu(null);
    setNotice("");
  }

  function useInChat(id) {
    pickScenario(id);
    focusChat.current = true;
    window.location.hash = "/chat";
    setLibraryOpen(false);
  }

  useEffect(() => {
    if (!pdfIds || ocrRevision == null) return;
    const controller = new AbortController();
    sendJson(`${api}/attachments`, "POST", { document_ids: pdfIds.split(",") }, controller.signal)
      .then((fresh) => {
        if (!controller.signal.aborted) {
          const versions = new Map(fresh.map((doc) => [doc.id, doc]));
          setDocuments((current) => current.map((doc) => versions.get(doc.id) ?? doc));
        }
      }).catch(() => {
        // Launch refreshes metadata again and exposes any request failure.
      });
    return () => controller.abort();
  }, [pdfIds, ocrRevision]);

  useEffect(() => {
    for (const doc of documents) {
      if (doc.format !== "pdf" || !doc.version || ocrStarted.current.has(doc.id) ||
        cards.get(doc.id)?.ocr_status !== "not_indexed") continue;
      const job = recognition.forDocument(doc.id);
      if (job.error) continue;
      ocrStarted.current.add(doc.id);
      if (!job.active && !job.pending && !job.queued) recognition.start(doc.id);
    }
  }, [documents, cards, recognition]);

  function updateTurn(id, changes) {
    setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, ...changes } : turn));
  }

  useEffect(() => {
    if (libraryOpen || !turnId || !latest.current) return;
    latest.current.scrollIntoView({ block: "start" });
  }, [libraryOpen, turnId]);

  useEffect(() => {
    if (!runId) return;
    const controller = new AbortController();
    let timeout;
    async function poll() {
      try {
        const run = await readJson(`${api}/runs/${runId}`, { signal: controller.signal });
        if (controller.signal.aborted) return;
        updateTurn(turnId, { run });
        if (!finalStates.has(run.state)) timeout = window.setTimeout(poll, 650);
      } catch (error) {
        if (!controller.signal.aborted) updateTurn(turnId, { error: error.message });
      }
    }
    poll();
    return () => { controller.abort(); window.clearTimeout(timeout); };
  }, [runId, turnId]);

  async function attachFiles(files) {
    if (attaching.current) return;
    if (documents.length + files.length > maxAttachments) {
      setNotice(`Можно прикрепить до ${maxAttachments} файлов.`);
      return;
    }
    attaching.current = true;
    setAdding(true);
    setMenu(null);
    setNotice("");
    try {
      const next = [];
      const failures = [];
      for (const file of files) {
        try {
          const query = new URLSearchParams({ filename: file.name });
          next.push(await readJson(`${api}/documents?${query}`, {
            method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: file,
          }));
        } catch (error) {
          failures.push(`${file.name} — ${error.message}`);
        }
      }
      const pdfs = next.filter(({ format }) => format === "pdf");
      pdfs.forEach(({ id }) => ocrStarted.current.add(id));
      setDocuments((current) => mergeDocs(current, next));
      if (pdfs.length) library.retry();
      setNotice(failures.join(" "));
      editor.current?.focus();
    } finally {
      attaching.current = false;
      setAdding(false);
    }
  }

  async function attachLibrary(id) {
    if (attaching.current) return;
    if (documents.length >= maxAttachments) {
      setNotice(`Можно прикрепить до ${maxAttachments} файлов.`);
      return;
    }
    attaching.current = true;
    setAdding(true);
    setNotice("");
    try {
      const card = await readJson(`${api}/documents/${encodeURIComponent(id)}`);
      setDocuments((current) => mergeDocs(current, [card]));
      setMenu(null);
      editor.current?.focus();
    } catch (error) {
      setNotice(error.message);
    } finally {
      attaching.current = false;
      setAdding(false);
    }
  }

  async function launch(settings) {
    if (inFlight.current || pending || attaching.current) return;
    const ids = settings.documents.map(({ id }) => id);
    const config = scenarios.find(({ id }) => id === settings.scenario);
    const { publicQuery } = settings;
    const scope = (docs) => settings.impact
      ? impactRoles.map(([key]) => docs.find(({ id }) => id === settings.impact[key])).filter(Boolean)
      : localScope(docs, settings.mentionIds);
    const issue = scenarioInputIssue(config, scope(settings.documents), catalog.data, null, { checkConsent: false });
    if (issue) { setNotice(issue); return; }
    if (config.operations.some(({ id }) => id !== "spelling") &&
      scope(settings.documents).some((doc) => ocrState(doc, cards, recognition)?.waiting)) {
      setNotice("Распознаю PDF. Запрос можно отправить после распознавания.");
      return;
    }
    if (/(?:^|\s)[$@]/.test(settings.question)) {
      setNotice("Выберите сценарий через $ или документ через @ из подсказок.");
      return;
    }
    inFlight.current = true;
    setStarting(true);
    setNotice("");
    setMenu(null);
    const id = crypto.randomUUID();
    let added = false;
    try {
      const fresh = ids.length ? await sendJson(`${api}/attachments`, "POST", { document_ids: ids }) : [];
      setDocuments((current) => current.map((doc) => fresh.find((item) => item.id === doc.id) ?? doc));
      const pdf = selectedPdf(fresh, settings.mentionIds);
      const fullText = config.operations.some(({ id }) => id === "full_ai") &&
        pdf && settings.consent?.id === pdf.id && settings.consent.version === pdf.version
        ? { document_id: pdf.id, version: pdf.version, approved: true } : null;
      const scoped = scope(fresh);
      const freshIssue = scenarioInputIssue(config, scoped, catalog.data, fullText);
      if (freshIssue) {
        setConsent(null);
        setNotice(freshIssue);
        return;
      }
      const impactScoped = scope(fresh);
      const labels = impactScoped.map((doc, index) => {
        const prefix = settings.impact ? `${impactRoles[index][1]}: ` : settings.mentionIds.length ? "@" : "";
        return prefix + attachmentLabel(doc, fresh);
      });
      const { question, scenario, mentionIds, title, icon, summaryFormat } = settings;
      const managed = scenario === "search" && !publicQuery && !settings.excerptIds?.length
        && catalog.data?.wizard === "available";
      setTurns((current) => [...current, { question, scenario, mentionIds, title, icon, summaryFormat, publicQuery, managed,
        documents: fresh, id, labels, impact: settings.impact }]);
      added = true;
      if (settings.submittedDraft != null) {
        setDraft((current) => current === settings.submittedDraft ? "" : current);
      }
      if (scenario === "search" && !ids.length && !publicQuery) {
        const libraryResult = await searchLibrary(question, false);
        updateTurn(id, { libraryResult, run: { state: "completed" } });
        if (managed) {
          const localRequest = await librarySourcesRequest(libraryResult, question);
          const local = localRequest ? await runScenario(localRequest, () => {}) : null;
          await assistSearch(localRequest, local?.result.sources || [], fresh, question);
        }
        return;
      }
      const request = publicQuery ? publicSearchRequest(publicQuery) : {
        scenario_id: scenario, query: summaryFormat === "tasks" ? `${tasksPrompt} ${question}`.trim() : question,
        document_ids: ids,
        mention_ids: settings.mentionIds,
        ...(settings.impact && { change_impact: settings.impact }),
        versions: Object.fromEntries(scoped.filter((doc) => doc.version).map((doc) => [doc.id, doc.version])),
        permissions: {
          allow_model: !!fullText || !!settings.excerptIds?.length,
          full_text: fullText,
          excerpt_ids: settings.excerptIds ?? [],
        },
      };
      if (managed) {
        const run = await runScenario(request, (_, progress) => updateTurn(id, { run: progress }));
        updateTurn(id, { run });
        if (run.state === "completed") await assistSearch(request, run.result.sources, fresh);
        return;
      }
      const run = await sendJson(`${api}/runs`, "POST", request);
      updateTurn(id, { run });
    } catch (error) {
      if (added) updateTurn(id, { error: error.message });
      else setNotice(error.message);
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }

  async function assistSearch(request, sources, documents, initialText = "") {
    const next = await approveSearchModel(request, sources, initialText);
    if (!next) return;
    const id = crypto.randomUUID();
    setTurns((current) => [...current, {
      id, title: "DeepSeek", scenario: "search", documents, mentionIds: [],
      labels: [], modelReply: true, managed: true,
    }]);
    try {
      const run = await runScenario(next, (_, progress) => updateTurn(id, { run: progress }));
      const error = run.state === "completed" ? searchModelIssue(run.result) : "";
      updateTurn(id, error ? { error } : { run });
    } catch (error) {
      updateTurn(id, { error: error.message });
    }
  }

  async function openWebSearch(initialText = documents.length ? "" : draft.trim()) {
    if (busy || adding || catalog.data?.wizard !== "available") return;
    const publicQuery = await confirmPublicSearch(initialText);
    if (!publicQuery) return;
    launch({ documents: [], mentionIds: [], scenario: "search", question: publicQuery,
      title: "Поиск в интернете", publicQuery });
  }

  function restore(turn, nextScenario) {
    setDocuments(turn.documents);
    setMentionIds(turn.mentionIds);
    setSelected(nextScenario);
    setSummaryFormat(nextScenario === "summary" ? turn.summaryFormat ?? "paragraph" : "paragraph");
    setImpact(nextScenario === "change_impact" ? turn.impact : {});
    setExplicitScenario(nextScenario !== "search");
    setConsent(null);
    setDraft("");
    setNotice("");
    setMenu(null);
    editor.current?.focus();
  }

  async function cancel(id) {
    try {
      const run = await readJson(`${api}/runs/${id}/cancel`, { method: "POST" });
      updateTurn(lastTurn.id, { run });
    } catch (error) {
      setNotice(error.message);
    }
  }

  return (
    <div className="scenario-workspace">
      <nav className="scenario-navigation" aria-label="Основная навигация">
        <a href="#/chat" aria-current={!libraryOpen ? "page" : undefined}>Чат</a>
        <a href={libraryHash} aria-current={libraryOpen ? "page" : undefined}>Библиотека сценариев</a>
        <a href="#/library">Библиотека документов</a>
      </nav>
      <div hidden={!libraryOpen}>
        <ScenarioLibrary active={libraryOpen} catalog={catalog} custom={custom} choices={scenarios} onUse={useInChat} />
      </div>
      <main className="scenario-chat" hidden={libraryOpen}>
      <section className="scenario-dialog" aria-labelledby="scenario-heading">
        <h1 id="scenario-heading">Поиск</h1>
        <div className="scenario-conversation" aria-label="Диалог">
          {turns.length === 0 && <p className="scenario-empty">
            Задайте вопрос по библиотеке или прикрепите документы для поиска по ним.
          </p>}
          {turns.map((turn) => (
            <div key={turn.id} ref={turn.id === turnId ? latest : null} className="scenario-turn-anchor">
              <ScenarioReply turn={turn} busy={busy || adding} onCancel={cancel} topics={catalog.data?.topics}
                canReviewPackage={catalog.data?.wizard === "available"}
                onSendToModel={catalog.data?.wizard === "available" && !turn.publicQuery && !turn.modelReply && ["search", "summary"].includes(turn.scenario)
                  ? (excerptIds) => {
                    restore(turn, turn.scenario);
                    launch({ ...turn, consent: null, excerptIds });
                  }
                  : undefined}
                onFollowUp={() => turn.publicQuery ? openWebSearch("") : restore(turn, "search")}
                onRerun={() => {
                  if (turn.publicQuery) { openWebSearch(turn.publicQuery); return; }
                  restore(turn, turn.scenario);
                  setDraft(turn.question);
                }}
                onAttach={() => { if (!busy) { restore(turn, turn.scenario); setMenu("attach"); } }} />
            </div>
          ))}
        </div>
        <ScopeComposer documents={documents} mentionIds={isImpact ? [] : mentionIds} draft={draft} setDraft={setDraft} editor={editor}
          library={library} attachFiles={attachFiles} attachLibrary={attachLibrary} menu={menu} setMenu={setMenu}
          busy={busy} adding={adding} fullPdf={fullPdf} consent={consent} setConsent={setConsent} canSubmit={canSubmit}
          onWebSearch={selected === "search" && configuration ? openWebSearch : null}
          webAvailable={catalog.data?.wizard === "available"}
          summaryFormat={selected === "summary" ? summaryFormat : null} setSummaryFormat={setSummaryFormat}
          impact={isImpact ? impact : null} setImpact={setImpact}
          notice={notice || (unbound && menu !== "scenario" && menu !== "mention"
            ? "Выберите сценарий через $ или документ через @ из подсказок."
            : !busy && !adding && (explicitScenario || documents.length) ? inputIssue : "")}
          scenario={explicitScenario ? configuration : null} scenarios={scenarios} onPickScenario={pickScenario}
          onClearScenario={() => {
            setSelected("search");
            setExplicitScenario(false);
            setConsent(null);
            setNotice("");
            editor.current?.focus();
          }}
          hints={queryHints[selected] ?? ["Запрос или уточнение…", "Запрос уточняет задачу выбранного сценария."]}
          ocr={documents.flatMap((doc) => {
            const state = ocrState(doc, cards, recognition);
            if (!state || (isImpact && (!impactIds.includes(doc.id) || !(state.waiting || state.retry)))) return [];
            return [{ ...state, id: doc.id, title: attachmentLabel(doc, documents) }];
          })}
          retryOcr={recognition.start}
          toggleMention={(id) => {
            setMentionIds((current) => current.includes(id) ? current.filter((key) => key !== id) : [...current, id]);
            setConsent(null);
          }} remove={(id) => {
            ocrStarted.current.delete(id);
            setDocuments((current) => current.filter((doc) => doc.id !== id));
            setMentionIds((current) => current.filter((key) => key !== id));
            setImpact((current) => Object.fromEntries(Object.entries(current).filter(([, value]) => value !== id)));
            setConsent(null);
          }}
          onSubmit={() => launch({
            documents, mentionIds: isImpact ? [] : mentionIds, scenario: selected, question: isImpact ? "" : draft.trim(), submittedDraft: draft,
            impact: isImpact ? impact : null,
            summaryFormat: selected === "summary" ? summaryFormat : null,
            consent: hasFullReview ? consent : null, title: configuration?.title ?? defaultTitle, icon: configuration?.icon,
          })} />
      </section>
      </main>
    </div>
  );
}
