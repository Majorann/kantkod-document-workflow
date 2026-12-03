import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

const libraryUrl = "/api/v1/library";

async function readJson(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) throw new Error("Сервис временно недоступен.");
  return response.json();
}

function DocumentCard({ document, onChoose }) {
  return (
    <article className="card">
      <h3>{document.title}</h3>
      {(document.number || document.date) && (
        <p>{[document.number && `№ ${document.number}`, document.date].filter(Boolean).join(" · ")}</p>
      )}
      <p className="muted">
        {document.indexed_pages.length
          ? `Страниц с распознанным текстом: ${document.indexed_pages.length}`
          : "Распознанный текст недоступен"}
      </p>
      <div className="actions">
        <a href={document.pdf_url} target="_blank" rel="noreferrer">Открыть PDF</a>
        <button type="button" className="link" onClick={() => onChoose(document.id)}>
          Спросить по этому документу
        </button>
      </div>
    </article>
  );
}

function SearchResult({ result, onChoose }) {
  return (
    <section aria-label="Результат поиска">
      <h2>Результат</h2>
      {result.answer && <p className="answer">{result.answer}</p>}
      <p role="status">{result.message}</p>
      {result.evidence.map((excerpt) => (
        <article className="card" key={excerpt.fragment_id}>
          <h3>{excerpt.title} · страница {excerpt.page}</h3>
          <blockquote>{excerpt.quote}</blockquote>
          <a href={excerpt.pdf_url} target="_blank" rel="noreferrer">Открыть PDF</a>
        </article>
      ))}
      {result.documents.map((document) => (
        <DocumentCard document={document} key={document.id} onChoose={onChoose} />
      ))}
    </section>
  );
}

function Relationships({ details }) {
  return (
    <section aria-label="Приложения и связанные документы">
      <h2>Приложения и связанные документы</h2>
      {!details && <p role="status">Ищу ссылки в доступном тексте…</p>}
      {details?.error && <p role="alert">{details.error}</p>}
      {details?.items?.length === 0 && <p>В доступном тексте связи не найдены.</p>}
      {details?.items?.map((item, index) => (
        <article className="card" key={`${item.evidence.fragment_id}-${index}`}>
          <h3>{item.label}</h3>
          <p>{item.message}</p>
          <blockquote><mark>{item.evidence.quote}</mark></blockquote>
          <div className="actions">
            <a href={item.evidence.pdf_url} target="_blank" rel="noreferrer">
              Открыть источник · страница {item.evidence.page}
            </a>
            {item.document && (
              <a href={item.document.pdf_url} target="_blank" rel="noreferrer">Открыть связанный PDF</a>
            )}
          </div>
        </article>
      ))}
    </section>
  );
}

function Filing({ documentId, onChoose }) {
  const [cases, setCases] = useState([]);
  const [choice, setChoice] = useState("");
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    readJson(`${libraryUrl}/cases`, { signal: controller.signal }).then(setCases).catch((error) => {
      if (!controller.signal.aborted) setNotice(error.message);
    });
    return () => controller.abort();
  }, []);

  const current = cases.find((item) => item.documents.some((document) => document.id === documentId));
  const confirmedCases = cases.filter((item) => item.documents.length);

  async function confirm(event) {
    event.preventDefault();
    if (!choice || pending) return;
    setPending(true);
    setNotice("");
    try {
      await readJson(`${libraryUrl}/${documentId}/case`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ case_id: choice }),
      });
      setCases(await readJson(`${libraryUrl}/cases`));
      setNotice("Назначение сохранено.");
    } catch (error) {
      setNotice(error.message);
    } finally {
      setPending(false);
    }
  }

  if (!cases.length && !notice) return null;
  return (
    <section aria-label="Дела по номенклатуре">
      <h2>Дела по номенклатуре</h2>
      {documentId && cases.length > 0 && (
        <form className="card" onSubmit={confirm}>
          <p>{current ? `Подтверждено дело ${current.index} · ${current.title}` : "Документ ожидает назначения."}</p>
          <div className="actions">
            <label htmlFor="case-choice">Дело</label>
            <select id="case-choice" value={choice || current?.id || ""} onChange={(event) => setChoice(event.target.value)} disabled={pending}>
              <option value="" disabled>Выберите дело</option>
              {cases.map((item) => <option value={item.id} key={item.id}>{item.index} · {item.title}</option>)}
            </select>
            <button type="submit" disabled={!choice || pending}>Подтвердить дело</button>
          </div>
        </form>
      )}
      {notice && <p role="status">{notice}</p>}
      {cases.length > 0 && <h3>Черновик описи</h3>}
      {confirmedCases.length > 0 && (
        <p><a href={`${libraryUrl}/archive`} download>Скачать электронный архив (ZIP)</a></p>
      )}
      {confirmedCases.map((item) => (
        <article className="card" key={item.id}>
          <h3>{item.index} · {item.title}</h3>
          <p>Срок хранения · {item.retention}</p>
          <ul>
            {item.documents.map((document) => (
              <li key={document.id}>
                <a href={document.pdf_url} target="_blank" rel="noreferrer">{document.title}</a>
                {document.date && ` · ${document.date}`}
                {document.number && ` · № ${document.number}`}
                <button type="button" className="link" onClick={() => onChoose(document.id)}>Спросить по документу</button>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}

function App() {
  const [documents, setDocuments] = useState([]);
  const [scope, setScope] = useState("");
  const [question, setQuestion] = useState("");
  const [allowModel, setAllowModel] = useState(false);
  const [result, setResult] = useState(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [relationships, setRelationships] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    readJson(libraryUrl, { signal: controller.signal }).then(setDocuments).catch((error) => {
      if (!controller.signal.aborted) setNotice(error.message);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!scope) return undefined;
    const controller = new AbortController();
    readJson(`${libraryUrl}/${scope}/relationships`, { signal: controller.signal }).then((items) => {
      setRelationships({ documentId: scope, items });
    }).catch((error) => {
      if (!controller.signal.aborted) setRelationships({ documentId: scope, error: error.message });
    });
    return () => controller.abort();
  }, [scope]);

  function chooseDocument(documentId) {
    setScope(documentId);
    setResult(null);
    document.getElementById("question")?.focus();
  }

  async function submit(event) {
    event.preventDefault();
    const text = question.trim();
    if (!text || busy) return;
    setBusy(true);
    setNotice("");
    setResult(null);
    try {
      setResult(await readJson(`${libraryUrl}/search`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: text, document_id: scope || null, allow_model: allowModel }),
      }));
    } catch (error) {
      setNotice(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <h1>Внутренний документооборот</h1>
      <form className="search" onSubmit={submit} aria-busy={busy}>
        <label htmlFor="question">Спросить по документам</label>
        <div className="input-row">
          <input id="question" value={question} onChange={(event) => setQuestion(event.target.value)}
            placeholder="Кто подписал постановление № 655?" maxLength={400} required />
          <button type="submit" disabled={busy || !question.trim()}>{busy ? "Ищу…" : "Спросить"}</button>
        </div>
        <label htmlFor="scope">Область поиска</label>
        <select id="scope" value={scope} onChange={(event) => setScope(event.target.value)} disabled={busy}>
          <option value="">Вся библиотека</option>
          {documents.map((document) => (
            <option value={document.id} key={document.id}>{document.title}</option>
          ))}
        </select>
        <label className="permission">
          <input type="checkbox" checked={allowModel} onChange={(event) => setAllowModel(event.target.checked)} />
          Разрешить отправку вопроса и разрешённых выдержек в DeepSeek
        </label>
      </form>
      {notice && <p role="alert">{notice}</p>}
      {result ? <SearchResult result={result} onChoose={chooseDocument} /> : (
        <section aria-label="Библиотека">
          <h2>Библиотека</h2>
          {documents.length === 0 && <p>В локальной библиотеке пока нет документов.</p>}
          {documents.map((document) => (
            <DocumentCard document={document} key={document.id} onChoose={chooseDocument} />
          ))}
        </section>
      )}
      {scope && <Relationships details={relationships?.documentId === scope ? relationships : null} />}
      <Filing key={scope} documentId={scope} onChoose={chooseDocument} />
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
