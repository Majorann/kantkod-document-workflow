import React, { useEffect, useId, useRef, useState } from "react";
import { threadTitle } from "./chat-history.js";
import { libraryUrl, RequestError, useResource } from "./ui.jsx";

const archiveOptions = [
  ["ocr", "Распознанный текст (OCR)", "В деле нет сохранённого распознанного текста."],
  ["relationships", "Связи между документами", "Нет данных о связях внутри дела."],
];
const checksLabel = "Результаты проверок и замечания";
const chatDate = new Intl.DateTimeFormat("ru-RU");

function transcriptText({ turns }) {
  return turns.map(({ question, reply, error }) => {
    const user = `Вы\n${question}`;
    if (!reply) return error ? `${user}\n\nОшибка\n${error}` : user;
    const { artifact, evidence = [] } = reply;
    const author = reply.mode === "deepseek" ? "DeepSeek" : "Локальный поиск";
    const sources = evidence.map(({ title, page, quote }) => `${title} · стр. ${page}\n${quote}`);
    return [user, [author, reply.markdown, reply.local_answer, reply.message,
      artifact && `${artifact.title}\n${artifact.markdown}`, ...sources].filter(Boolean).join("\n")].join("\n\n");
  }).join("\n\n");
}

function ArchiveOption({ label, reason, checked, disabled, onChange }) {
  const reasonId = useId();
  return (
    <div className="case-share-option">
      <label>
        <input type="checkbox" checked={checked} disabled={disabled || !!reason} onChange={onChange}
          aria-describedby={reason ? reasonId : undefined} />
        {label}
      </label>
      {reason && <p className="muted" id={reasonId}>{reason}</p>}
    </div>
  );
}

export function CaseShare({ caseId, title, index, documentCount, threads, onClose }) {
  const endpoint = `${libraryUrl}/cases/${encodeURIComponent(caseId)}/archive`;
  const availability = useResource(`${endpoint}/options`);
  const [transcripts] = useState(() => threads.filter(({ turns }) => turns.length).map((thread) => ({
    id: thread.id,
    title: threadTitle(thread),
    created_at: Number.isFinite(Date.parse(thread.createdAt)) ? new Date(thread.createdAt).toISOString() : null,
    text: transcriptText(thread),
  })));
  const [options, setOptions] = useState({ ocr: false, relationships: false, checks: false });
  const [includeChats, setIncludeChats] = useState(false);
  const [selectedChats, setSelectedChats] = useState(() => new Set());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const heading = useRef(null);
  const downloadRequest = useRef(null);

  useEffect(() => {
    heading.current.focus();
    return () => downloadRequest.current?.abort();
  }, []);

  async function download() {
    if (downloadRequest.current || (includeChats && !selectedChats.size)) return;
    const controller = new AbortController();
    downloadRequest.current = controller;
    setPending(true);
    setError("");
    const unavailable = "Не удалось скачать ZIP. Попробуйте ещё раз.";

    try {
      const chats = includeChats ? transcripts.filter(({ id }) => selectedChats.has(id)) : [];
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...options, chats: chats.map(({ title, created_at, text }) => ({ title, created_at, text })) }),
        signal: controller.signal,
      }).catch(() => { throw new Error(unavailable); });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(typeof body?.detail === "string" ? body.detail : unavailable);
      }
      if (!response.headers.get("Content-Type")?.startsWith("application/zip")) throw new Error(unavailable);
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `case-${caseId}.zip`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      onClose();
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      downloadRequest.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return (
    <div className="case-share">
      <h2 id="case-share-title" ref={heading} tabIndex={-1}>Поделиться</h2>
      <p>Дело {index && `${index} · `}«{title}».<br />В архиве — опись и PDF ({documentCount}).</p>
      {availability.error && <RequestError message="Не удалось проверить наличие дополнительных данных."
        retry={availability.retry} />}
      {!availability.data && !availability.error && <p className="muted" role="status">Проверяю наличие данных…</p>}
      <ArchiveOption label={checksLabel} checked={options.checks} disabled={pending || !availability.data}
        reason={availability.data?.checks === false ? "Для текущих PDF нет актуальных результатов проверок." : undefined}
        onChange={(event) => {
          const checked = event.target.checked;
          setOptions((current) => ({ ...current, checks: checked }));
        }} />
      <details>
        <summary>Что ещё включить</summary>
        <div className="case-share-options">
          {archiveOptions.map(([key, label, emptyReason]) => (
            <ArchiveOption key={key} label={label} checked={options[key]} disabled={pending || !availability.data}
              reason={availability.data?.[key] === false ? emptyReason : undefined} onChange={(event) => {
                const checked = event.target.checked;
                setOptions((current) => ({ ...current, [key]: checked }));
              }} />
          ))}
          <ArchiveOption label="Чаты по делу" checked={includeChats} disabled={pending}
            reason={transcripts.length ? undefined : "В деле нет сохранённых переписок."} onChange={(event) => {
              setIncludeChats(event.target.checked);
              if (!event.target.checked) setSelectedChats(new Set());
            }} />
          {includeChats && (
            <div className="case-share-chats" role="group" aria-label="Переписки по делу" tabIndex={0}>
              <p className="muted">Выберите переписки. Они сохранятся отдельными текстовыми файлами для чтения.</p>
              {transcripts.map(({ id, title, created_at, text }) => (
                <div key={id}>
                  <label>
                    <input type="checkbox" checked={selectedChats.has(id)} disabled={pending} onChange={(event) => {
                      const checked = event.target.checked;
                      setSelectedChats((current) => {
                        const next = new Set(current);
                        if (checked) next.add(id);
                        else next.delete(id);
                        return next;
                      });
                    }} />
                    <span>{title}<span className="muted case-share-chat-date">{created_at
                      ? <time dateTime={created_at}>{chatDate.format(new Date(created_at))}</time> : "Дата не сохранена"}</span></span>
                  </label>
                  <details>
                    <summary>Посмотреть переписку</summary>
                    <pre>{text}</pre>
                  </details>
                </div>
              ))}
            </div>
          )}
        </div>
      </details>
      {error && <RequestError message={error} />}
      <div className="case-actions">
        <button type="button" className="button secondary" onClick={onClose}>Закрыть</button>
        <button type="button" className="button primary" disabled={pending || (includeChats && !selectedChats.size)} onClick={download}>
          {pending ? "Готовлю ZIP…" : "Скачать ZIP"}
        </button>
      </div>
    </div>
  );
}
