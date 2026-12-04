import React, { useEffect, useRef, useState } from "react";
import { CaseShare } from "./case-share.jsx";
import { caseChatScope, emptyThreads } from "./chat-history.js";
import { DocumentChat } from "./document-chat.jsx";
import { DocumentStatus, documentTextCoverage } from "./document-status.jsx";
import {
  DocumentDate, documentUrl, inventoryUrl, libraryUrl, PdfLink, RequestError, sendJson, uploadPdf, useResource,
} from "./ui.jsx";

const casesUrl = `${libraryUrl}/cases`;
export const documentDragType = "application/x-kantkod-document";

export function acceptsCaseDrop(transfer) {
  return transfer.types.includes(documentDragType) || transfer.types.includes("Files");
}

export function caseDropContents(transfer) {
  const documentId = transfer.getData(documentDragType);
  return { documentIds: documentId ? [documentId] : [], files: [...transfer.files] };
}

export function useCases(library) {
  const cases = useResource(casesUrl);
  const inFlight = useRef(new Set());
  const attaching = useRef(new Set());
  const [pendingIds, setPendingIds] = useState([]);
  const [attachments, setAttachments] = useState({});

  function recordAssignment(document, caseId) {
    cases.setData((list) => (list ?? []).map((item) => {
      const alreadyListed = item.documents.some(({ id }) => id === document.id);
      if (item.id === caseId && !alreadyListed) return { ...item, documents: [...item.documents, document] };
      if (item.id !== caseId && alreadyListed) {
        return { ...item, documents: item.documents.filter(({ id }) => id !== document.id) };
      }
      return item;
    }));
  }

  async function assign(document, selectedCaseId) {
    const pending = inFlight.current;
    if (pending.has(document.id)) return;
    pending.add(document.id);
    setPendingIds([...pending]);

    try {
      const { case_id: caseId } = await sendJson(`${libraryUrl}/${encodeURIComponent(document.id)}/case`, "PUT", {
        case_id: selectedCaseId,
      });
      recordAssignment(document, caseId);
      return true;
    } finally {
      pending.delete(document.id);
      setPendingIds([...pending]);
    }
  }

  async function save(values, caseId) {
    if (caseId) {
      const settings = await sendJson(`${casesUrl}/${encodeURIComponent(caseId)}/settings`, "PUT", values);
      cases.setData((list) => (list ?? []).map((item) => item.id === caseId ? { ...item, title: settings.title } : item));
      return caseId;
    }
    const item = await sendJson(casesUrl, "POST", values);
    cases.setData((list) => [...(list ?? []), item]);
    if (!cases.data) cases.retry();
    return item.id;
  }

  async function attach(caseId, { documentIds = [], files = [] }) {
    if ((!documentIds.length && !files.length) || attaching.current.has(caseId)) return;
    attaching.current.add(caseId);
    setAttachments((current) => ({ ...current, [caseId]: { pending: true } }));
    const errors = [];
    let added = 0;
    for (const id of new Set(documentIds)) {
      const document = library.data?.find((item) => item.id === id);
      try {
        if (!document) throw new Error("Документ не найден в библиотеке.");
        if (!await assign(document, caseId)) throw new Error("Назначение уже сохраняется.");
        added++;
      } catch (error) {
        errors.push(`${document?.title ?? id}. ${error.message}`);
      }
    }
    for (const file of files) {
      try {
        recordAssignment(await uploadPdf(file, caseId), caseId);
        added++;
      } catch (error) {
        errors.push(`${file.name}. ${error.message}`);
      }
    }
    if (files.length && added) library.retry();
    if (added) cases.retry();
    attaching.current.delete(caseId);
    setAttachments((current) => ({ ...current, [caseId]: { added, errors } }));
  }

  return { ...cases, pendingIds, assign, save, attach, attachments };
}

export function CaseEditor({ editor, cases, chats, onClose, onSaved }) {
  const dialog = useRef(null);
  const shareTrigger = useRef(null);
  const settings = useResource(editor.id ? `${casesUrl}/${encodeURIComponent(editor.id)}/settings` : null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [sharing, setSharing] = useState(false);

  useEffect(() => { dialog.current.showModal(); }, []);
  useEffect(() => {
    if (!sharing) shareTrigger.current?.focus();
  }, [sharing]);

  async function submit(event) {
    event.preventDefault();
    if (pending) return;
    const values = Object.fromEntries(new FormData(event.currentTarget));
    if (Object.entries(values).some(([field, value]) => field !== "instructions" && !value.trim())) {
      setError(editor.id ? "Укажите название дела." : "Заполните название, индекс и срок хранения.");
      return;
    }
    setPending(true);
    setError("");
    try {
      onSaved(await cases.save(values, editor.id), editor);
    } catch (failure) {
      setError(failure.message);
      setPending(false);
    }
  }

  return (
    <dialog className="surface case-editor" ref={dialog} onClose={onClose}
      aria-labelledby={sharing ? "case-share-title" : "case-editor-title"}
      onCancel={(event) => {
        if (pending || sharing) event.preventDefault();
        if (sharing) setSharing(false);
      }}>
      {sharing && <CaseShare caseId={editor.id} title={settings.data.title}
        index={cases.data?.find(({ id }) => id === editor.id)?.index}
        documentCount={cases.data?.find(({ id }) => id === editor.id)?.documents.length ?? 0}
        threads={chats.history.get(caseChatScope(editor.id)) ?? emptyThreads} onClose={() => setSharing(false)} />}
      <div hidden={sharing}>
        <h2 id="case-editor-title">{editor.id ? "Настройки дела" : "Новое дело"}</h2>
        {editor.id && settings.error && <RequestError message={settings.error} retry={settings.retry} />}
        {editor.id && !settings.data && !settings.error && <p role="status">Загружаю настройки…</p>}
        {editor.id && !settings.data && <button type="button" className="button secondary" onClick={onClose}>Закрыть</button>}
        {(!editor.id || settings.data) && (
          <form className="case-fields" onSubmit={submit}>
            <label>Название<input name="title" maxLength={200} required defaultValue={settings.data?.title} /></label>
            {!editor.id && (
              <div className="case-fields-row">
                <label>Индекс дела<input name="index" maxLength={80} required placeholder="01-01" /></label>
                <label>Срок хранения<input name="retention" maxLength={120} required /></label>
              </div>
            )}
            <label>Инструкции для DeepSeek<textarea name="instructions" rows={4} maxLength={4000}
              defaultValue={settings.data?.instructions} placeholder="Например, указывай сроки и ответственных в таблице" /></label>
            {!!(editor.files?.length || editor.documentIds?.length) && <p className="muted" role="status">
              Будет прикреплено файлов: {(editor.files?.length ?? 0) + (editor.documentIds?.length ?? 0)}.
            </p>}
            {error && <RequestError message={error} />}
            <div className="case-actions">
              {editor.id && <button ref={shareTrigger} type="button" className="button secondary" disabled={pending}
                onClick={() => setSharing(true)}>Поделиться</button>}
              <button type="button" className="button secondary" onClick={onClose} disabled={pending}>Отмена</button>
              <button type="submit" className="button primary" disabled={pending}>
                {pending ? "Сохраняю…" : editor.id ? "Сохранить" : "Создать дело"}
              </button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}

export function Filing({ document, cases }) {
  const suggestion = useResource(`${libraryUrl}/${encodeURIComponent(document.id)}/case-suggestion`);
  const [choice, setChoice] = useState("");
  const [notice, setNotice] = useState(null);
  const saving = cases.pendingIds.includes(document.id);
  const list = cases.data ?? [];
  const current = list.find((item) => item.documents.some(({ id }) => id === document.id));
  const selected = list.find((item) => item.id === (choice || current?.id));
  const suggested = list.find((item) => item.id === suggestion.data?.case_id);

  async function confirm(event) {
    event.preventDefault();
    if (!selected || selected.id === current?.id || saving) return;
    setNotice(null);

    try {
      if (await cases.assign(document, selected.id)) {
        setChoice("");
        setNotice({ success: true });
      }
    } catch (error) {
      setNotice({ error: error.message });
    }
  }

  if (cases.error) return <RequestError message={cases.error} retry={cases.retry} />;
  if (!cases.data) return <p className="muted" role="status">Загружаю номенклатуру…</p>;

  return (
    <div className="filing">
      <div className="assignment">
        <span className="eyebrow">Текущее назначение</span>
        <p className="assignment-name">
          {current ? `${current.index} · ${current.title}` : "Дело ещё не выбрано"}
        </p>
        {current && <a className="text-link" href={inventoryUrl(current.id, document.id)}>Посмотреть в описи</a>}
      </div>
      {list.length ? (
        <form className="filing-form" onSubmit={confirm} aria-busy={saving}>
          {suggested && !current && (
            <div className="assignment">
              <p>Подходит дело {suggested.index} · {suggested.title}</p>
              <p className="meta-label">
                Найдено «{suggestion.data.phrase}»{suggestion.data.page ? ` на стр. ${suggestion.data.page}` : " в названии"}.
              </p>
              <button type="button" className="button secondary" disabled={saving || choice === suggested.id}
                onClick={() => { setChoice(suggested.id); setNotice(null); }}>Выбрать это дело</button>
            </div>
          )}
          {suggestion.error && !current && <RequestError message={suggestion.error} retry={suggestion.retry} />}
          <label className="control-label" htmlFor="case-choice">Дело по номенклатуре</label>
          <select id="case-choice" value={selected?.id ?? ""} disabled={saving}
            aria-describedby={selected ? "case-retention" : undefined}
            onChange={(event) => {
              setChoice(event.target.value);
              setNotice(null);
            }}>
            <option value="" disabled>Выберите дело</option>
            {list.map((item) => (
              <option value={item.id} key={item.id}>{item.index} · {item.title}</option>
            ))}
          </select>
          {selected && <p className="meta-label" id="case-retention">Срок хранения · {selected.retention}</p>}
          <button type="submit" className="button primary"
            disabled={!selected || selected.id === current?.id || saving}>
            {saving ? "Сохраняю…" : "Подтвердить дело"}
          </button>
          {notice?.error && <RequestError message={notice.error} />}
          {notice?.success && <p className="success" role="status">Назначение сохранено.</p>}
        </form>
      ) : <p className="muted">В номенклатуре пока нет доступных дел.</p>}
    </div>
  );
}

function CaseAttachments({ item, cases, library }) {
  const [documentId, setDocumentId] = useState("");
  const picker = useRef(null);
  const existing = new Set(item.documents.map(({ id }) => id));
  const available = (library.data ?? []).filter(({ id }) => !existing.has(id));
  const status = cases.attachments[item.id];

  function attachDocument(event) {
    event.preventDefault();
    if (!documentId || existing.has(documentId)) return;
    cases.attach(item.id, { documentIds: [documentId] });
    setDocumentId("");
  }

  return (
    <div className="case-attachments">
      <form className="case-actions" onSubmit={attachDocument}>
        <select aria-label="Документ из библиотеки" value={documentId} onChange={(event) => setDocumentId(event.target.value)}>
          <option value="">Выберите документ из библиотеки</option>
          {available.map((document) => <option key={document.id} value={document.id}>{document.title}</option>)}
        </select>
        <button type="submit" className="button secondary" disabled={!documentId || status?.pending}>Прикрепить</button>
      </form>
      <input ref={picker} type="file" accept=".pdf,application/pdf" multiple hidden onChange={(event) => {
        cases.attach(item.id, { files: [...event.target.files] });
        event.target.value = "";
      }} />
      <button type="button" className="button secondary" onClick={() => picker.current.click()} disabled={status?.pending}>
        Загрузить PDF
      </button>
      {status?.pending && <p className="muted" role="status">Прикрепляю файлы…</p>}
      {!!status?.added && <p className="success" role="status">Прикреплено: {status.added}.</p>}
      {!!status?.errors?.length && <RequestError message={status.errors.join(" ")} />}
    </div>
  );
}

function CaseChat({ item, chats }) {
  const [allowModel, setAllowModel] = useState(false);
  const total = item.documents.length;
  const available = item.documents.filter(({ indexed_pages }) => indexed_pages.length > 0).length;
  return (
    <section className="surface case-chat" aria-labelledby="case-chat-title">
      <header className="case-chat-heading">
        <h2 id="case-chat-title">Чат по делу</h2>
        <label className="permission">
          <input type="checkbox" checked={allowModel} onChange={(event) => setAllowModel(event.target.checked)} />
          Разрешить отправку вопроса, инструкции дела и разрешённых выдержек в DeepSeek
        </label>
      </header>
      <div className="case-search-coverage muted" role="status">
        <p>Для поиска доступны {available} из {total} документов</p>
        {available === 0 ? (
          <p>Нажмите «Распознать» у PDF в описи, чтобы начать поиск.</p>
        ) : available < total && (
          <p>Чат ищет только по готовым файлам, в которых доступен текст.</p>
        )}
      </div>
      <DocumentChat active caseItem={item} chats={chats} allowModel={allowModel} />
    </section>
  );
}

export function Inventory({ cases, caseId, documentId, library, recognition, chats, onEdit }) {
  const list = cases.data ?? [];
  const selected = list.find(({ id }) => id === caseId) ?? list[0];
  const libraryDocuments = new Map(library.data?.map((document) => [document.id, document]));
  const documents = (selected?.documents ?? []).map((document) => libraryDocuments.get(document.id) ?? document);
  const hasDocuments = list.some((item) => item.documents.length > 0);
  const highlighted = useRef(null);
  const [shareCaseId, setShareCaseId] = useState(null);
  const reviewRevision = JSON.stringify([recognition.status?.revision, selected?.id, selected?.documents.map(({ id }) => id)]);
  const reviews = useResource(selected?.documents.length
    ? `${casesUrl}/${encodeURIComponent(selected.id)}/completeness` : null, reviewRevision);

  useEffect(() => {
    if (highlighted.current) {
      highlighted.current.focus({ preventScroll: true });
      highlighted.current.scrollIntoView({ block: "nearest" });
    }
  }, [selected?.id, documentId]);

  useEffect(() => setShareCaseId(null), [selected?.id]);

  return (
    <section>
      <header className="section-heading">
        <h1 tabIndex={-1}>Дела и опись</h1>
        {hasDocuments ? (
          <a className="button secondary" href={`${libraryUrl}/archive`} download>Скачать общий архив ZIP</a>
        ) : (
          <button type="button" className="button secondary" disabled>Скачать общий архив ZIP</button>
        )}
      </header>
      {cases.error && <RequestError message={cases.error} retry={cases.retry} />}
      {!cases.error && !cases.data && <p className="empty surface" role="status">Загружаю опись…</p>}
      {cases.data?.length === 0 && (
        <p className="empty surface" role="status">В номенклатуре пока нет доступных дел.</p>
      )}
      {selected && (
        <>
          <section className="surface inventory-sheet" data-case-drop
            onDragOver={(event) => {
              if (!acceptsCaseDrop(event.dataTransfer) || cases.attachments[selected.id]?.pending) return;
              event.preventDefault();
            }}
            onDrop={(event) => {
              if (!acceptsCaseDrop(event.dataTransfer)) return;
              event.preventDefault();
              cases.attach(selected.id, caseDropContents(event.dataTransfer));
            }}>
            <header>
              <div>
                <span className="eyebrow">Дело {selected.index}</span>
                <h2>{selected.title}</h2>
                <p className="meta-label">Срок хранения · {selected.retention}</p>
              </div>
              <div className="case-actions">
                <button type="button" className="button primary" onClick={() => setShareCaseId(selected.id)}>
                  Скачать ZIP этого дела
                </button>
                <button type="button" className="button secondary" onClick={() => onEdit({ id: selected.id })}>
                  Настройки дела
                </button>
              </div>
            </header>
            <CaseAttachments key={selected.id} item={selected} cases={cases} library={library} />
            {reviews.error && selected.documents.length > 0 &&
              <RequestError message={reviews.error} retry={reviews.retry} />}
            {documents.length > 0 ? (
              <ul className="inventory-documents" aria-label="Подтверждённые документы">
                {documents.map((document) => {
                  const isHighlighted = document.id === documentId;
                  const { active, queued, pending, error } = recognition.forDocument(document.id);
                  const busy = active || queued || pending;
                  const status = active ? "Распознаётся" : queued || pending ? "В очереди"
                    : error ? "Не удалось распознать" : null;
                  const coverage = status ? "" : documentTextCoverage(document, true);
                  return (
                    <li key={document.id} className={isHighlighted ? "highlighted" : undefined}
                      ref={isHighlighted ? highlighted : null} tabIndex={isHighlighted ? -1 : undefined}
                      aria-current={isHighlighted ? "true" : undefined}>
                      <div className="inventory-document-info">
                        <div className="inventory-document-heading">
                          <a className="document-link" href={documentUrl(document.id)}>{document.title}</a>
                          <span className="meta-label" role="status">
                            {status ?? <DocumentStatus document={document} inventory />}
                          </span>
                        </div>
                        {(document.number || document.date || coverage) && (
                          <div className="metadata">
                            {document.number && <span>№ {document.number}</span>}
                            {document.date && <DocumentDate date={document.date} />}
                            {coverage && <span>{coverage}</span>}
                          </div>
                        )}
                        {error && !busy && <p className="request-error" role="alert">{error}</p>}
                        <CaseReviewLink documentId={document.id} review={reviews.data?.[document.id]} />
                      </div>
                      <div className="case-actions">
                        <button type="button" className="button secondary" onClick={() => recognition.start(document.id)}
                          disabled={!recognition.status || busy}>
                          {error && !busy ? "Повторить" : "Распознать"}
                        </button>
                        <PdfLink className="text-link" href={document.pdf_url}>Открыть PDF</PdfLink>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="muted">Перетащите PDF сюда или выберите документ из библиотеки.</p>}
          </section>
          <CaseChat key={selected.id} chats={chats} item={{ ...selected, documents }} />
          {shareCaseId === selected.id && <CaseArchiveDialog key={`archive/${selected.id}`} item={selected}
            threads={chats.history.get(caseChatScope(selected.id)) ?? emptyThreads} onClose={() => setShareCaseId(null)} />}
        </>
      )}
    </section>
  );
}

function CaseReviewLink({ documentId, review }) {
  const statusLabels = { stale: "проверка устарела", not_checked: "проверка не запускалась" };
  const label = review?.state === "completed" ? [
    review.needs_review > 0 ? `на сверку: ${review.needs_review}` : "",
    review.mismatch > 0 ? `отсутствуют: ${review.mismatch}` : "",
  ].filter(Boolean).join(" · ") || "проверка завершена"
    : statusLabels[review?.state];
  return (
    <a className="text-link case-review-link" href={`${documentUrl(documentId)}/completeness`}>
      Комплектность{label && ` · ${label}`}
    </a>
  );
}

function CaseArchiveDialog({ item, threads, onClose }) {
  const dialog = useRef(null);
  useEffect(() => {
    dialog.current.showModal();
    dialog.current.querySelector("h2")?.focus();
  }, []);
  return (
    <dialog className="surface case-editor" aria-labelledby="case-share-title" ref={dialog} onClose={onClose}>
      <CaseShare caseId={item.id} title={item.title} index={item.index} documentCount={item.documents.length}
        threads={threads} onClose={() => dialog.current.close()} />
    </dialog>
  );
}
