import React, { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { caseChatScope, countMessages, emptyThreads } from "./chat-history.js";
import { ChatIcon } from "./chat-icons.jsx";
import { libraryUrl, RequestError, sendJson, SourceLink } from "./ui.jsx";

const starters = [
  ["Краткая сводка", "Кратко изложи содержание документа и выдели главное."],
  ["Поручения и сроки", "Собери поручения, ответственных и сроки в таблицу."],
  ["Чек-лист", "Составь чек-лист действий по документу."],
  ["Черновик записки", "Подготовь черновик служебной записки по документу."],
];
const tabLabels = { relationships: "Приложения и связи", filing: "Дело", rubrics: "Рубрики" };
const artifactLabels = { summary: "Сводка", table: "Таблица", checklist: "Чек-лист", draft: "Черновик" };
const markdownComponents = {
  a: ({ children }) => <span>{children}</span>,
  table: ({ children }) => <div className="chat-table"><table>{children}</table></div>,
};

function Markdown({ children }) {
  return (
    <div className="chat-markdown">
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}
        components={markdownComponents}>{children}</ReactMarkdown>
    </div>
  );
}

function downloadArtifact(artifact, evidence, contextId, caseChat) {
  const pages = [...new Set(evidence.map((source) => source.page))];
  const sources = caseChat ? [...new Set(evidence.map((source) => `${source.title} · стр. ${source.page}`))].join("\n")
    : `Документ ${contextId} · стр. ${pages.join(", ")}`;
  const content = `# ${artifact.title}\n\n${artifact.markdown}\n\n${sources}\n`;
  const url = URL.createObjectURL(new Blob([content], { type: "text/markdown;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${contextId}-${artifact.kind}.md`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Suggestions({ reply, showPage, openTab, draftQuestion, pending }) {
  if (!reply.actions.length) return null;
  return (
    <div className="chat-actions" aria-label="Предложения DeepSeek" role="group">
      {reply.actions.map((action) => {
        if (action.kind === "source") {
          const source = reply.evidence.find((item) => item.fragment_id === action.fragment_id);
          return source && (
            <SourceLink key={action.fragment_id} source={source} showPage={showPage}>
              Открыть стр. {source.page}
            </SourceLink>
          );
        }
        if (action.kind === "tab") {
          return (
            <button key={action.tab} type="button" className="button secondary" onClick={() => openTab(action.tab)}>
              {tabLabels[action.tab]}
            </button>
          );
        }
        return (
          <button key={action.question} type="button" className="button secondary" disabled={pending}
            onClick={() => draftQuestion(action.question)}>{action.question}</button>
        );
      })}
    </div>
  );
}

function ChatAnswer({ reply, documentId, showPage, openTab, draftQuestion, pending, caseChat }) {
  return (
    <div className="chat-reply">
      <p className="chat-author">{reply.mode === "deepseek" ? "DeepSeek" : "Локальный поиск"}</p>
      {reply.markdown && <Markdown>{reply.markdown}</Markdown>}
      {reply.local_answer && <p className="chat-local-answer">{reply.local_answer}</p>}
      {reply.message && <p className="muted">{reply.message}</p>}
      {reply.artifact && (
        <section className="chat-artifact" aria-label={reply.artifact.title}>
          <div className="chat-artifact-header">
            <div>
              <p className="chat-author">{artifactLabels[reply.artifact.kind]}</p>
              <h3>{reply.artifact.title}</h3>
            </div>
            <button type="button" className="chat-tool" aria-label="Скачать .md" title="Скачать .md"
              onClick={() => downloadArtifact(reply.artifact, reply.evidence, documentId, caseChat)}>
              <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3" />
              </svg>
            </button>
          </div>
          <Markdown>{reply.artifact.markdown}</Markdown>
        </section>
      )}
      <Suggestions reply={reply} showPage={showPage} openTab={openTab} draftQuestion={draftQuestion} pending={pending} />
      {reply.evidence.length > 0 && (
        <details className="chat-evidence">
          <summary>Источники ({reply.evidence.length})</summary>
          {reply.evidence.map((source, index) => (
            <div className="chat-source" key={`${source.fragment_id}-${index}`}>
              <blockquote>{source.quote}</blockquote>
              <SourceLink source={source} showPage={showPage}>
                {caseChat ? `${source.title} · стр. ${source.page}` : `Показать стр. ${source.page}`}
              </SourceLink>
            </div>
          ))}
        </details>
      )}
    </div>
  );
}

export function DocumentChat({ active, document, showPage, openTab, chats, chatId, caseItem, allowModel }) {
  const scope = caseItem ? caseChatScope(caseItem.id) : document.id;
  const endpoint = caseItem ? `/cases/${encodeURIComponent(caseItem.id)}/chat` : `/${encodeURIComponent(document.id)}/chat`;
  const threads = chats.history.get(scope) ?? emptyThreads;
  const [threadId, setThreadId] = useState(() => threads.find((thread) => thread.id === chatId)?.id ?? threads[0]?.id ?? null);
  const [draft, setDraft] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const transcript = useRef(null);
  const input = useRef(null);
  const turns = threads.find((thread) => thread.id === threadId)?.turns ?? emptyThreads;
  const pending = turns.some((turn) => chats.pendingTurns.has(turn.id));
  const hasText = caseItem ? caseItem.documents.some((item) => item.indexed_pages.length > 0) : document.indexed_pages.length > 0;
  const context = caseItem ? "делу" : "документу";

  useEffect(() => {
    if (!active) return;
    const log = transcript.current;
    log.scrollTop = showHistory ? 0 : log.scrollHeight;
  }, [active, showHistory, turns, pending]);

  function draftQuestion(question) {
    setDraft(question);
    input.current.focus();
  }

  function selectThread(nextId) {
    setShowHistory(false);
    setThreadId(nextId);
    setDraft("");
  }

  async function ask(question, retryId = null) {
    if (!question.trim() || pending || !hasText) return;
    const activeId = threadId ?? crypto.randomUUID();
    const turn = { id: retryId ?? crypto.randomUUID(), question };
    const previous = retryId ? turns.slice(0, -1) : turns;
    setThreadId(activeId);
    setDraft("");
    chats.markPending(turn.id, true);
    chats.updateTurn(scope, activeId, turn);
    try {
      const reply = await sendJson(`${libraryUrl}${endpoint}`, "POST", {
        question,
        previous_questions: previous.filter((turn) => turn.reply).slice(-4).map((turn) => turn.question),
        ...(caseItem ? { allow_model: allowModel } : {}),
      });
      chats.updateTurn(scope, activeId, { ...turn, reply });
    } catch (error) {
      chats.updateTurn(scope, activeId, { ...turn, error: error.message });
    } finally {
      chats.markPending(turn.id, false);
    }
  }

  return (
    <div className="document-chat" data-ready={hasText || turns.length > 0}>
      <header className="chat-heading">
        <button className="chat-tool" type="button" aria-expanded={showHistory}
          aria-label={showHistory ? "К переписке" : "История чатов"} title={showHistory ? "К переписке" : "История чатов"}
          onClick={() => setShowHistory((value) => !value)}>
          <ChatIcon kind={showHistory ? "message" : "menu"} />
        </button>
        <button className="chat-tool" type="button" aria-label="Новый чат" title="Новый чат" onClick={() => selectThread(null)}>
          <ChatIcon kind="new" />
        </button>
      </header>
      <div className="chat-log" ref={transcript} role="log" aria-label="Переписка">
        {showHistory ? (
          <section className="chat-history-panel" aria-label="История чатов">
            <h2>История чатов</h2>
            {threads.length === 0 ? <p className="muted">Сохранённых чатов пока нет.</p> : (
              <ul>
                {threads.map((thread) => (
                  <li key={thread.id}>
                    <button type="button" className="chat-history-item" aria-current={thread.id === threadId ? "true" : undefined}
                      onClick={() => selectThread(thread.id)}>
                      <span className="chat-history-title">{thread.turns[0].question}</span>
                      <span className="chat-history-count" aria-label={`Сообщений: ${countMessages(thread.turns)}`}>
                        {countMessages(thread.turns)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ) : <>
        {chats.unsaved.has(scope) && <p className="muted" role="status">Браузер не смог сохранить этот чат.</p>}
        {!turns.length && (
          <div className="chat-welcome">
            <p className="muted">{caseItem ? (hasText ? "Задайте вопрос по документам дела." : "Распознайте один из файлов дела, чтобы начать чат.")
              : hasText ? "Задайте вопрос или выберите, что подготовить по документу." : "Распознайте документ, чтобы начать чат."}</p>
            {hasText && !caseItem && <div className="chat-actions">
              {starters.map(([label, question]) => (
                <button key={label} type="button" className="button secondary"
                  onClick={() => draftQuestion(question)}>{label}</button>
              ))}
            </div>}
          </div>
        )}
        {turns.map((turn, index) => (
          <div className="chat-turn" key={turn.id}>
            <div className="chat-question">
              <p className="chat-author">Вы</p>
              <p>{turn.question}</p>
            </div>
            {chats.pendingTurns.has(turn.id) && <p className="muted" role="status">Готовлю ответ…</p>}
            {!turn.reply && !chats.pendingTurns.has(turn.id) && (
              <RequestError message={turn.error ?? "Запрос прерван."}
                retry={!pending && hasText && index === turns.length - 1 ? () => ask(turn.question, turn.id) : undefined} />
            )}
            {turn.reply && <ChatAnswer reply={turn.reply} documentId={caseItem?.id ?? document.id} showPage={showPage} openTab={openTab}
              draftQuestion={draftQuestion} pending={pending} caseChat={!!caseItem} />}
          </div>
        ))}
        </>}
      </div>
      <form className="chat-composer" hidden={showHistory} onSubmit={(event) => {
        event.preventDefault();
        ask(draft.trim());
      }}>
        <div className="chat-input-row">
          <textarea ref={input} aria-label={`Сообщение по ${context}`} value={draft} maxLength={400} rows={2}
            placeholder={`Вопрос по ${context}`} disabled={!hasText}
            onChange={(event) => setDraft(event.target.value)} />
          <button className="chat-send" type="submit" aria-label="Отправить сообщение" title="Отправить сообщение"
            disabled={!hasText || pending || !draft.trim()}>
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 19V5M5 12l7-7 7 7" />
            </svg>
          </button>
        </div>
      </form>
    </div>
  );
}
