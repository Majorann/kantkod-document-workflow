import React, { useEffect, useRef, useState } from "react";
import { readJson, sendJson, useResource } from "./ui.jsx";
import { finalStates, ScenarioIcon, ScenarioRail, ScenarioReply } from "./scenario-ui.jsx";
import "./scenario-workspace.css";

const api = "/api/v1/scenarios";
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

function ScopeComposer({ documents, mentionIds, draft, setDraft, menu, setMenu, editor, busy, adding, canSubmit,
  library, attachFiles, attachLibrary, remove, toggleMention, onSubmit, fullPdf, consent, setConsent, notice }) {
  const [bookQuery, setBookQuery] = useState("");
  const [mentionFilter, setMentionFilter] = useState("");
  const [mentionIndex, setMentionIndex] = useState(0);
  const fileInput = useRef(null);
  const activeMention = useRef(null);
  const options = documents.filter((doc) => fileLabel(doc).toLowerCase().includes(mentionFilter.toLowerCase()));
  const libraryOptions = (library.data ?? []).filter((doc) => !documents.some(({ id }) => id === doc.id)
    && doc.title.toLowerCase().includes(bookQuery.toLowerCase())).slice(0, 20);

  function updateDraft(event) {
    const { value, selectionStart } = event.target;
    setDraft(value);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(value.slice(0, selectionStart));
    if (match) {
      activeMention.current = { start: selectionStart - match[1].length - 1, end: selectionStart };
      setMentionFilter(match[1]);
      setMentionIndex(0);
      setMenu("mention");
    } else if (menu === "mention") {
      setMenu(null);
    }
  }

  function pickMention(doc) {
    if (activeMention.current) {
      const { start, end } = activeMention.current;
      setDraft(draft.slice(0, start) + draft.slice(end));
    }
    activeMention.current = null;
    toggleMention(doc.id);
    setMenu(null);
    editor.current?.focus();
  }

  function handleKey(event) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape" && menu) {
      event.preventDefault();
      editor.current?.focus();
      setMenu(null);
    } else if (menu === "mention" && options.length && ["ArrowUp", "ArrowDown"].includes(event.key)) {
      event.preventDefault();
      const direction = event.key === "ArrowDown" ? 1 : -1;
      setMentionIndex((index) => (index + direction + options.length) % options.length);
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      if (menu === "mention") {
        if (options[mentionIndex]) pickMention(options[mentionIndex]);
      } else {
        event.currentTarget.form.requestSubmit();
      }
    }
  }

  return (
    <form className="scenario-composer" onSubmit={(event) => {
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
        {fullPdf && (
          <label className="scenario-consent">
            <input type="checkbox" checked={consent?.id === fullPdf.id && consent.version === fullPdf.version}
              disabled={busy} onChange={(event) => setConsent(event.target.checked ? fullPdf : null)} />
            Разрешаю отправить доступный текст этой версии файла «{fileLabel(fullPdf)}» в DeepSeek
          </label>
        )}
        <div className="scenario-inputrow">
          <textarea ref={editor} rows={1} maxLength={4000} value={draft} aria-label="Вопрос или запрос"
            placeholder={documents.length ? "Задайте вопрос или уточните задачу…" : "Прикрепите файл и задайте вопрос…"}
            onChange={updateDraft} onKeyDown={handleKey} aria-autocomplete="list"
            aria-controls={menu === "mention" ? "scenario-mentions" : undefined}
            aria-activedescendant={menu === "mention" && options[mentionIndex] ? `scenario-option-${mentionIndex}` : undefined} />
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
            <button type="button" className="scenario-icon-button" disabled={!documents.length || busy}
              aria-label="Упомянуть документ" title="Упомянуть документ" aria-expanded={menu === "mention"} onClick={() => {
                activeMention.current = null;
                setMentionFilter("");
                setMentionIndex(0);
                setMenu(menu === "mention" ? null : "mention");
                editor.current?.focus();
              }}><ScenarioIcon name="at" /></button>
            <button type="submit" className="scenario-icon-button scenario-send" disabled={!canSubmit} aria-label="Отправить"
              title="Отправить"><ScenarioIcon name="send" /></button>
          </div>
        </div>
        {menu === "attach" && (
          <div className="scenario-popover" onKeyDown={(event) => {
            if (event.key === "Escape") { setMenu(null); editor.current?.focus(); }
          }}>
            <button type="button" className="scenario-upload-option" onClick={() => fileInput.current?.click()}>
              <ScenarioIcon name="plus" /> Загрузить PDF, DOCX или XLSX
            </button>
            <label htmlFor="scenario-existing">Прикрепить из библиотеки</label>
            <input id="scenario-existing" value={bookQuery} placeholder="Фильтр по названию"
              onChange={(event) => setBookQuery(event.target.value)} />
            <div className="scenario-popover-options">
              {libraryOptions.map((doc) => <button type="button" key={doc.id} disabled={adding}
                onClick={() => attachLibrary(doc.id)}><ScenarioIcon name="file" />{doc.title}</button>)}
              {!libraryOptions.length && <p>{library.error || (library.data ? "Нет подходящих файлов." : "Загружаю библиотеку…")}</p>}
            </div>
          </div>
        )}
        {menu === "mention" && (
          <div className="scenario-popover">
            <strong>Упомянуть прикреплённый документ</strong>
            <ul id="scenario-mentions" className="scenario-popover-options" role="listbox" aria-label="Прикреплённые документы">
              {options.map((doc, index) => (
                <li key={doc.id} role="option" aria-selected={index === mentionIndex} id={`scenario-option-${index}`}
                  onMouseDown={(event) => event.preventDefault()} onClick={() => pickMention(doc)}>
                  <ScenarioIcon name="at" />{attachmentLabel(doc, documents)}{mentionIds.includes(doc.id) ? " · выбран" : ""}
                </li>
              ))}
            </ul>
            {!options.length && <p role="status">Среди прикреплённых файлов совпадений нет.</p>}
          </div>
        )}
      </div>
      {(adding || mentionIds.length > 0) && <small className="scenario-scope-hint">
        {adding ? "Прикрепляю документы…" : `Область запроса · ${mentionIds.length} из ${documents.length} файлов`}
      </small>}
    </form>
  );
}

export function ScenarioWorkspace({ active, library }) {
  const catalog = useResource(active ? `${api}/catalog` : null);
  const custom = useResource(active ? `${api}/custom` : null);
  const [documents, setDocuments] = useState([]);
  const [mentionIds, setMentionIds] = useState([]);
  const [draft, setDraft] = useState("");
  const [selected, setSelected] = useState("search");
  const [consent, setConsent] = useState(null);
  const [turns, setTurns] = useState([]);
  const [menu, setMenu] = useState(null);
  const [notice, setNotice] = useState("");
  const [adding, setAdding] = useState(false);
  const [starting, setStarting] = useState(false);
  const editor = useRef(null);
  const latest = useRef(null);
  const inFlight = useRef(false);
  const attaching = useRef(false);
  const [lastTurn] = turns.slice(-1);
  const pending = lastTurn && !lastTurn.error && (!lastTurn.run || !finalStates.has(lastTurn.run.state));
  const runId = pending ? lastTurn.run?.id : null;
  const turnId = lastTurn?.id;
  const busy = starting || !!pending;
  const configuration = catalog.data?.builtins.find((item) => item.id === selected)?.draft
    ?? custom.data?.find((item) => item.id === selected);
  const hasFullReview = configuration?.operations.some(({ id }) => id === "full_ai");
  const fullPdf = hasFullReview ? selectedPdf(documents, mentionIds) : null;
  const consentCurrent = fullPdf && consent?.id === fullPdf.id && consent.version === fullPdf.version;
  const canSubmit = !busy && !adding && documents.length > 0 && (selected !== "search" || !!draft.trim())
    && (selected !== "full_ai" || !!consentCurrent);

  function updateTurn(id, changes) {
    setTurns((current) => current.map((turn) => turn.id === id ? { ...turn, ...changes } : turn));
  }

  useEffect(() => {
    if (!active || !turnId || !latest.current) return;
    latest.current.scrollIntoView({ block: "start" });
  }, [active, turnId]);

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
      setDocuments((current) => mergeDocs(current, next));
      if (next.some(({ format }) => format === "pdf")) library.retry();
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
    if (!ids.length) return;
    if (/(?:^|\s)@/.test(settings.question)) {
      setNotice("Выберите документ из подсказок @ или уберите незавершённое упоминание.");
      return;
    }
    inFlight.current = true;
    setStarting(true);
    setNotice("");
    setMenu(null);
    const id = crypto.randomUUID();
    let added = false;
    try {
      const fresh = await sendJson(`${api}/attachments`, "POST", { document_ids: ids });
      setDocuments((current) => current.map((doc) => fresh.find((item) => item.id === doc.id) ?? doc));
      const pdf = selectedPdf(fresh, settings.mentionIds);
      const fullText = pdf && settings.consent?.id === pdf.id && settings.consent.version === pdf.version
        ? { document_id: pdf.id, version: pdf.version, approved: true } : null;
      if (settings.scenario === "full_ai" && !fullText) {
        setConsent(null);
        setNotice("Подтвердите передачу текста текущей версии PDF.");
        return;
      }
      const scoped = localScope(fresh, settings.mentionIds);
      const labels = scoped.map((doc) => (settings.mentionIds.length ? "@" : "") + attachmentLabel(doc, fresh));
      const { question, scenario, mentionIds, title } = settings;
      setTurns((current) => [...current, { question, scenario, mentionIds, title, documents: fresh, id, labels }]);
      added = true;
      setDraft("");
      const run = await sendJson(`${api}/runs`, "POST", {
        scenario_id: settings.scenario, query: settings.question, document_ids: ids,
        mention_ids: settings.mentionIds,
        versions: Object.fromEntries(scoped.filter((doc) => doc.version).map((doc) => [doc.id, doc.version])),
        permissions: {
          allow_model: !!(fullText || settings.excerptId),
          full_text: fullText,
          excerpt_ids: settings.excerptId ? [settings.excerptId] : [],
        },
      });
      updateTurn(id, { run });
    } catch (error) {
      if (added) updateTurn(id, { error: error.message });
      else setNotice(error.message);
    } finally {
      inFlight.current = false;
      setStarting(false);
    }
  }

  function restore(turn, nextScenario) {
    setDocuments(turn.documents);
    setMentionIds(turn.mentionIds);
    setSelected(nextScenario);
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
    <main className="scenario-workspace" hidden={!active}>
      <section className="scenario-dialog" aria-labelledby="scenario-heading">
        <h1 id="scenario-heading">Поиск по документам</h1>
        <div className="scenario-conversation" aria-label="Диалог">
          {turns.length === 0 && <p className="scenario-empty">
            Прикрепите документы, затем задайте вопрос или выберите сценарий.
          </p>}
          {turns.map((turn) => (
            <div key={turn.id} ref={turn.id === turnId ? latest : null} className="scenario-turn-anchor">
              <ScenarioReply turn={turn} busy={busy || adding} onCancel={cancel}
                onSendToModel={catalog.data?.wizard === "available" && ["search", "summary"].includes(turn.scenario)
                  ? (excerptId) => {
                    restore(turn, turn.scenario);
                    launch({ ...turn, consent: null, excerptId });
                  }
                  : undefined}
                onFollowUp={() => restore(turn, "search")}
                onRerun={() => {
                  restore(turn, turn.scenario);
                  if (turn.scenario === "full_ai") {
                    setDraft(turn.question);
                    setNotice("Подтвердите передачу текста и запустите проверку.");
                  } else {
                    launch({ ...turn, consent: null });
                  }
                }}
                onAttach={() => { if (!busy) { restore(turn, turn.scenario); setMenu("attach"); } }} />
            </div>
          ))}
        </div>
        <ScopeComposer documents={documents} mentionIds={mentionIds} draft={draft} setDraft={setDraft} editor={editor}
          library={library} attachFiles={attachFiles} attachLibrary={attachLibrary} menu={menu} setMenu={setMenu}
          busy={busy} adding={adding} fullPdf={fullPdf} consent={consent} setConsent={setConsent} canSubmit={canSubmit}
          notice={notice || (selected === "full_ai" && !fullPdf ? "Для полной проверки выберите один PDF." : "")}
          toggleMention={(id) => {
            setMentionIds((current) => current.includes(id) ? current.filter((key) => key !== id) : [...current, id]);
            setConsent(null);
          }} remove={(id) => {
            setDocuments((current) => current.filter((doc) => doc.id !== id));
            setMentionIds((current) => current.filter((key) => key !== id));
            setConsent(null);
          }}
          onSubmit={() => launch({
            documents, mentionIds, scenario: selected, question: draft.trim(),
            consent: hasFullReview ? consent : null, title: selected === "search" ? defaultTitle : configuration?.title ?? selected,
          })} />
      </section>
      <ScenarioRail catalog={catalog} custom={custom} selected={selected} onSelect={(id) => {
        setSelected(id);
        setConsent(null);
        setMenu(null);
        setNotice("");
      }} />
    </main>
  );
}
