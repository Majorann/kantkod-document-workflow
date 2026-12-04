import React, { useEffect, useEffectEvent, useRef, useState } from "react";
import { emptyThreads, searchChatScope } from "./chat-history.js";
import { DocumentStatus } from "./document-status.jsx";
import { Answer, documentUrl, inventoryUrl, libraryUrl, pdfLabel, readJson, RequestError, searchLibrary, SourceLink, uploadPdf } from "./ui.jsx";

function parseQuery(value) {
  const question = value.trim();
  const mention = /(^|\s)([@$])/.exec(question);
  if (!mention) return { query: question };
  const start = mention.index + mention[1].length;
  return {
    prefix: mention[2],
    before: question.slice(0, start),
    query: question.slice(start + 1).trim(),
  };
}

function normalize(value) {
  return value.toLocaleLowerCase("ru").replaceAll("ё", "е").replace(/\s+/g, " ").trim();
}

function caseLabel(item) {
  return `${item.index} · ${item.title}`;
}

const casePrefix = "дело:";

function matchNames(documents, cases, query) {
  const term = normalize(query);
  const caseOnly = term.startsWith(casePrefix);
  const caseTerm = caseOnly ? term.slice(casePrefix.length).trim() : term.replace(/^дело(?:\s+|$)/, "");
  return {
    documents: caseOnly ? [] : documents.filter((document) => normalize(pdfLabel(document.title)).includes(term)),
    cases: cases.filter((item) => normalize(caseLabel(item)).includes(caseTerm)),
  };
}

async function findByName(query) {
  const caseOnly = normalize(query).startsWith(casePrefix);
  const [library, inventory] = await Promise.allSettled([
    caseOnly ? [] : readJson(libraryUrl),
    readJson(`${libraryUrl}/cases`),
  ]);
  if (inventory.status === "rejected" && (caseOnly || library.status === "rejected")) throw inventory.reason;

  const matches = matchNames(library.value ?? [], inventory.value ?? [], query);
  const total = matches.documents.length + matches.cases.length;
  const label = total ? `Найдено по названию или индексу: ${total}.` : "По этому запросу ничего не найдено.";
  const unavailable = library.status === "rejected" ? " Библиотека недоступна."
    : inventory.status === "rejected" ? " Номенклатура дел недоступна." : "";
  return {
    documents: matches.documents,
    cases: matches.cases.map(({ id, index, title }) => ({ id, index, title })),
    evidence: [],
    message: label + unavailable,
  };
}

function nameSuggestions(documents, cases, query) {
  const matches = matchNames(documents, cases, query);
  const mixed = matches.documents.length > 0 && matches.cases.length > 0;
  const limit = mixed ? 3 : 5;
  return [
    ...matches.documents.slice(0, limit).map((card) => ({
      id: `document/${card.id}`,
      label: pdfLabel(card.title),
      value: pdfLabel(card.title),
    })),
    ...matches.cases.slice(0, limit).map((item) => ({
      id: `case/${item.id}`,
      label: `Дело ${caseLabel(item)}`,
      value: `${casePrefix} ${caseLabel(item)}`,
    })),
  ];
}

async function findDocumentMention(filename, question, allowModel) {
  const library = await readJson(libraryUrl);
  const documents = library.filter((document) => normalize(pdfLabel(document.title)) === normalize(filename));
  if (documents.length !== 1 || !question) {
    const message = documents.length > 1 ? "Найдено несколько файлов с таким именем. Откройте нужную карточку."
      : documents.length ? "Файл найден в библиотеке." : `Файл «${filename}» не найден в библиотеке.`;
    return { documents, evidence: [], message };
  }

  const [document] = documents;
  const asksRelationships = /документ[а-яё]*[^?!.]{0,80}(?:связан|упомина)|связанн[а-яё]*\s+документ|связан[а-яё]*\s+с\s+(?:ним|этим\s+документом)|ссылки\s+на\s+другие\s+документы/iu.test(question);
  if (!asksRelationships) return { ...await searchLibrary(question, allowModel, document.id), documents };
  if (!document.indexed_pages.length) {
    return { documents, evidence: [], message: "Сначала распознайте PDF, чтобы проверить связи по его тексту." };
  }

  const asksOverview = /о\s+ч[её]м\s+(?:(?:этот|данный)\s+)?(?:документ|акт|приказ|постановление)(?=$|[\s?!.,])/iu.test(question);
  const [content, relationships] = await Promise.allSettled([
    asksOverview ? searchLibrary("О чём этот документ?", allowModel, document.id) : null,
    readJson(`${libraryUrl}/${encodeURIComponent(document.id)}/relationships`),
  ]);
  const result = content.status === "fulfilled" ? content.value : { evidence: [], message: content.reason.message };
  return {
    evidence: [],
    ...result,
    documents,
    relationships: relationships.value ?? [],
    relationshipError: relationships.status === "rejected" ? relationships.reason.message : "",
  };
}

async function findMatches(question, allowModel) {
  const { prefix, before, query } = parseQuery(question);
  if (prefix === "@") {
    const mention = /^(?:"([^"]+\.pdf)"|([^"][\s\S]*?\.pdf))(?=$|[\s,:;?!])([\s\S]*)$/iu.exec(query);
    if (mention && !normalize(query).startsWith(casePrefix)) {
      const [, quotedName, name, remainder] = mention;
      const scopedQuestion = `${before}${remainder.replace(/^[\s,:;?!]+/, "")}`.trim();
      return findDocumentMention(quotedName ?? name, scopedQuestion, allowModel);
    }
    const matches = await findByName(query);
    if (matches.documents.length || matches.cases.length || normalize(query).startsWith(casePrefix)) return matches;
  }

  const result = await searchLibrary(query, allowModel);
  if (result.status === "no_evidence") return { ...result, documents: [] };
  if (prefix !== "$") return result;

  const documents = result.documents.filter((document) => document.indexed_pages.length > 0);
  if (!documents.length && !result.evidence.length) {
    return { ...result, documents, message: "Подходящих документов с распознанным текстом нет." };
  }
  const message = documents.length === 1 && result.status === "choose_document"
    ? "Найден один документ с распознанным текстом." : result.message;
  return { ...result, documents, message };
}

function useFileDrop(active, onFiles) {
  const [dragging, setDragging] = useState(false);
  const upload = useEffectEvent(onFiles);

  useEffect(() => {
    if (!active) return;
    let depth = 0;
    const isFileDrag = (event) => event.dataTransfer?.types.includes("Files");
    const overSidebar = (event) => event.target instanceof Element && !!event.target.closest(".sidebar, dialog");

    function enter(event) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      depth += 1;
      setDragging(!overSidebar(event));
    }

    function over(event) {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      if (!overSidebar(event)) event.dataTransfer.dropEffect = "copy";
      setDragging(!overSidebar(event));
    }

    function clear() {
      depth = 0;
      setDragging(false);
    }

    function leave(event) {
      if (isFileDrag(event) && --depth <= 0) clear();
    }

    function drop(event) {
      if (!isFileDrag(event)) return;
      clear();
      if (event.defaultPrevented) return;
      event.preventDefault();
      upload([...event.dataTransfer.files]);
    }

    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    window.addEventListener("dragend", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
      window.removeEventListener("dragend", clear);
      window.removeEventListener("blur", clear);
      clear();
    };
  }, [active]);

  return dragging;
}

function SearchRelationships({ items, error }) {
  const confirmed = [...new Map(items.filter(({ status, document }) => status === "matched" && document)
    .map((item) => [item.document.id, item])).values()];
  const review = items.filter(({ status }) => status !== "matched").length;
  return (
    <section className="search-relationships" aria-label="Связанные документы">
      <h2>Связанные документы</h2>
      {error && <RequestError message={error} />}
      {!error && !confirmed.length && <p className="muted">Подтверждённых связей по упоминаниям в PDF не найдено.</p>}
      {confirmed.map(({ document, evidence }) => (
        <div className="source" key={document.id}>
          <a href={documentUrl(document.id)}>{pdfLabel(document.title)}</a>
          <blockquote>{evidence.quote}</blockquote>
          <SourceLink source={evidence}>Показать упоминание · стр. {evidence.page}</SourceLink>
        </div>
      ))}
      {review > 0 && <p className="muted">Упоминаний на ручную сверку: {review}.</p>}
    </section>
  );
}

function SearchReply({ turn, documents }) {
  if (turn.files) {
    return (
      <ul className="search-results" aria-label="Загрузка в библиотеку">
        {turn.reply.files.map(({ name, card, error }, index) => (
          <li key={index} className="search-result">
            {error ? <RequestError message={`${name} — ${error}`} /> : (
              <>
                <a href={documentUrl(card.id)}>{pdfLabel(card.title)}</a>
                <span>Сохранён в библиотеке</span>
                <DocumentStatus document={documents.find(({ id }) => id === card.id) ?? card} compact />
              </>
            )}
          </li>
        ))}
      </ul>
    );
  }

  return (
    <>
      {(turn.reply.message || turn.reply.answer || turn.reply.evidence.length > 0) && <Answer result={turn.reply} showDocumentTitle />}
      {turn.reply.relationships && (
        <SearchRelationships items={turn.reply.relationships} error={turn.reply.relationshipError} />
      )}
      {turn.reply.documents.length > 0 && (
        <ul className="search-results" aria-label="Найденные документы">
          {turn.reply.documents.map((card) => (
            <li className="search-result" key={card.id}>
              <a href={documentUrl(card.id)}>{pdfLabel(card.title)}</a>
              <DocumentStatus document={documents.find(({ id }) => id === card.id) ?? card} compact />
            </li>
          ))}
        </ul>
      )}
      {turn.reply.cases?.length > 0 && (
        <ul className="search-results" aria-label="Найденные дела">
          {turn.reply.cases.map((item) => (
            <li className="search-result" key={item.id}>
              <a href={inventoryUrl(item.id)}>Дело {caseLabel(item)}</a>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

export function SearchChat({ active, threadId, chats, library, cases, rubrics, allowModel, onCreate }) {
  const threads = chats.history.get(searchChatScope) ?? emptyThreads;
  const turns = threads.find((thread) => thread.id === threadId)?.turns ?? emptyThreads;
  const [drafts, setDrafts] = useState(() => new Map());
  const [mentionIndex, setMentionIndex] = useState(-1);
  const [dismissedMention, setDismissedMention] = useState(null);
  const transcript = useRef(null);
  const input = useRef(null);
  const fileInput = useRef(null);
  const documents = library.data ?? [];
  const draft = drafts.get(threadId) ?? "";
  const { prefix, before, query } = parseQuery(draft);
  const showSuggestions = (prefix === "@" || prefix === "$") && draft !== dismissedMention;
  const suggestions = !showSuggestions ? [] : prefix === "@"
    ? nameSuggestions(documents, cases.data ?? [], query)
    : (rubrics.data ?? []).filter((item) => normalize(item.title).includes(normalize(query))).slice(0, 10)
      .map((item) => ({ id: item.id, label: item.title, value: item.title }));
  const searching = turns.some((turn) => !turn.files && chats.pendingTurns.has(turn.id));
  const dragging = useFileDrop(active, addFiles);

  useEffect(() => {
    if (active && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [active, turns]);

  useEffect(() => {
    setMentionIndex(-1);
    setDismissedMention(null);
  }, [threadId]);

  function setDraft(value) {
    setDrafts((current) => {
      const next = new Map(current);
      if (value) next.set(threadId, value);
      else next.delete(threadId);
      return next;
    });
  }

  function startThread(keepDraft = false) {
    if (threadId) return threadId;
    const id = crypto.randomUUID();
    if (keepDraft && draft) {
      setDrafts((current) => {
        const next = new Map(current).set(id, draft);
        next.delete(null);
        return next;
      });
    }
    onCreate(id);
    return id;
  }

  async function runTurn(id, turn, perform) {
    chats.markPending(turn.id, true);
    chats.updateTurn(searchChatScope, id, turn);
    try {
      const reply = await perform();
      chats.updateTurn(searchChatScope, id, { ...turn, reply });
    } catch (error) {
      chats.updateTurn(searchChatScope, id, { ...turn, error: error.message });
    } finally {
      chats.markPending(turn.id, false);
    }
  }

  function ask(question, retryId = null) {
    if (!parseQuery(question).query || searching) return;
    const id = startThread();
    if (!retryId) setDraft("");
    runTurn(id, { id: retryId ?? crypto.randomUUID(), question }, () => findMatches(question, allowModel));
  }

  function addFiles(files) {
    if (!files.length) return;
    const id = startThread(true);
    const turn = { id: crypto.randomUUID(), files: files.map((file) => file.name) };
    runTurn(id, turn, async () => {
      const results = [];
      for (const file of files) {
        try {
          results.push({ name: file.name, card: await uploadPdf(file) });
        } catch (error) {
          results.push({ name: file.name, error: error.message });
        }
      }
      if (results.some(({ card }) => card)) library.retry();
      return { files: results };
    });
  }

  function insertMention(option) {
    const value = `${before}${prefix}${option.value}`;
    setDraft(value);
    setDismissedMention(value);
    setMentionIndex(-1);
    input.current.focus();
  }

  function handleComposerKey(event) {
    if (event.nativeEvent.isComposing) return;
    if (suggestions.length && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setDismissedMention(draft);
      setMentionIndex(-1);
      return;
    }
    if (suggestions.length && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      setMentionIndex((index) => event.key === "ArrowDown"
        ? (index + 1) % suggestions.length
        : (index <= 0 ? suggestions.length - 1 : index - 1));
      return;
    }
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      const selected = suggestions[mentionIndex];
      if (selected) insertMention(selected);
      else event.currentTarget.form.requestSubmit();
    }
  }

  return (
    <section className="search-chat" data-empty={!turns.length} hidden={!active} aria-labelledby="search-title">
      <header className="search-heading">
        <h1 id="search-title">Поиск по библиотеке</h1>
      </header>
      {chats.unsaved.has(searchChatScope) && <p className="muted" role="status">Браузер не смог сохранить историю поиска.</p>}
      {turns.length > 0 && (
        <div className="search-transcript" ref={transcript} role="log" aria-label="Переписка">
          {turns.map((turn) => {
            const pending = chats.pendingTurns.has(turn.id);
            return (
              <article className="search-turn" key={turn.id}>
                <div className="search-question">
                  {turn.files ? <ul aria-label="Вложения">{turn.files.map((name, index) => <li key={index}>{name}</li>)}</ul>
                    : <p>{turn.question}</p>}
                </div>
                {pending && <p className="muted" role="status">{turn.files ? "Загружаю в библиотеку…" : "Ищу по библиотеке…"}</p>}
                {!pending && !turn.reply && (
                  <RequestError message={turn.error ?? (turn.files ? "Загрузка прервана." : "Поиск прерван.")}
                    retry={!turn.files && !searching ? () => ask(turn.question, turn.id) : undefined} />
                )}
                {turn.reply && <SearchReply turn={turn} documents={documents} />}
              </article>
            );
          })}
        </div>
      )}
      <form className="search-composer" onSubmit={(event) => {
        event.preventDefault();
        ask(draft.trim());
      }}>
        {showSuggestions && prefix === "$" && suggestions.length === 0 && (
          <div className="search-suggestions" role="status">
            {rubrics.error ? "Не удалось загрузить рубрики. Введите тему вручную." : !rubrics.data ? "Загружаю рубрики…" : "Рубрики не найдены. Введите тему вручную."}
          </div>
        )}
        {suggestions.length > 0 && (
          <ul id="search-mentions" className="search-suggestions" role="listbox"
            aria-label={prefix === "@" ? "Документы и дела" : "Темы и рубрики"}>
            {suggestions.map((option, index) => (
              <li key={option.id} id={`search-mention-${index}`} role="option" aria-selected={mentionIndex === index}
                onPointerDown={(event) => event.preventDefault()} onClick={() => insertMention(option)}>
                {option.label}
              </li>
            ))}
          </ul>
        )}
        <div className="search-composer-row">
          <input ref={fileInput} type="file" accept=".pdf,application/pdf" multiple hidden
            onChange={(event) => {
              addFiles([...event.target.files]);
              event.target.value = "";
            }} />
          <button type="button" className="search-attach" aria-label="Загрузить PDF" title="Загрузить PDF"
            onClick={() => fileInput.current.click()}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
          </button>
          <textarea ref={input} rows={1} maxLength={400} value={draft} aria-label="Сообщение для поиска"
            placeholder="Введите запрос, @файл, @дело или $тему"
            aria-autocomplete="list" aria-controls={suggestions.length ? "search-mentions" : undefined}
            aria-activedescendant={suggestions[mentionIndex] ? `search-mention-${mentionIndex}` : undefined}
            onKeyDown={handleComposerKey}
            onChange={(event) => {
              setDraft(event.target.value);
              setDismissedMention(null);
              setMentionIndex(-1);
            }} />
          <button className="search-send" type="submit" disabled={!query || searching}
            aria-label="Отправить сообщение" title="Отправить сообщение">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
          </button>
        </div>
      </form>
      {dragging && (
        <div className="search-drop-overlay" role="status">
          <div className="search-drop-message">
            <strong>Отпустите, чтобы загрузить</strong>
            <span>PDF сохранится в библиотеке</span>
          </div>
        </div>
      )}
    </section>
  );
}
