import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Inventory, useCases } from "./cases.jsx";
import { Completeness } from "./completeness.jsx";
import { DocumentWorkspace } from "./document.jsx";
import { useRecognition } from "./recognition.js";
import { groupDocuments, RubricControls } from "./rubrics.jsx";
import { Sidebar } from "./sidebar.jsx";
import {
  Answer, DocumentDate, documentUrl, libraryUrl, pdfLabel, readJson, RequestError, sendJson, useResource, useSearch,
} from "./ui.jsx";
import "./style.css";

const maxPdfBytes = 100 * 1024 * 1024;

function readPage() {
  const [section, id, documentId] = window.location.hash.slice(2).split("/");
  if (section === "documents" && id) return { section, id };
  if (section === "cases") return { section, id, documentId };
  return { section: "library" };
}

function Registry({ documents }) {
  return (
    <div className="surface registry">
      <div className="registry-grid registry-heading" aria-hidden="true">
        <span>Документ</span><span>Номер</span><span>Дата</span>
      </div>
      <ul aria-label="Документы">
        {documents.map((document) => (
          <li className="registry-grid" key={document.id}>
            <a className="document-link" href={documentUrl(document.id)}>{pdfLabel(document.title)}</a>
            <span className="registry-meta">
              {document.number ? `№ ${document.number}` : <span aria-label="Номер не указан">—</span>}
            </span>
            <span className="registry-meta"><DocumentDate date={document.date} /></span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function matchRequisites(documents, question) {
  const query = question.toLocaleLowerCase("ru").replace(/\s+/g, " ");
  const number = /^(?:№\s*)?(\d[\p{L}\d/-]*)$/u.exec(query);
  if (number && !/^\d{4}-\d{2}-\d{2}$/.test(query)) {
    return documents.filter((document) => document.number?.toLocaleLowerCase("ru") === number[1]);
  }
  return documents.filter((document) => pdfLabel(document.title).toLocaleLowerCase("ru").includes(query));
}

function Library({ library, request, hidden, rubrics, rubricControls }) {
  const fileInput = useRef(null);
  const [uploading, setUploading] = useState(false);
  const [uploaded, setUploaded] = useState(0);
  const [uploadErrors, setUploadErrors] = useState([]);
  const [rubricFilter, setRubricFilter] = useState("*");
  const documents = library.data ?? [];
  const result = request?.result;
  const localMatches = request && !request.pending ? matchRequisites(documents, request.question) : [];
  const matches = new Map(localMatches.map((document) => [document.id, document]));

  if (result?.status !== "no_evidence") {
    for (const document of result?.documents ?? []) matches.set(document.id, document);
  }

  const shown = request ? [...matches.values()] : documents;
  const rubricsByDocument = new Map(
    (rubrics ?? []).flatMap((rubric) => rubric.document_ids.map((id) => [id, rubric])),
  );
  const groups = groupDocuments(shown, rubrics ?? [], rubricsByDocument).filter(
    (group) => rubricFilter === "*" || group.id === rubricFilter,
  );
  const hasEvidence = !!result?.evidence.length;
  const isQuestion = !!request && (/\?$|^(кто|что|как|когда|почему|где)\s/i.test(request.question));
  const showAnswer = result && (hasEvidence || (isQuestion && !shown.length && documents.length > 0));
  const noMatches = result && !shown.length && documents.length > 0;

  async function addFiles(event) {
    const files = Array.from(event.target.files);
    event.target.value = "";
    if (!files.length) return;

    setUploading(true);
    setUploaded(0);
    setUploadErrors([]);
    let count = 0;
    const errors = [];
    for (const file of files) {
      if (file.size > maxPdfBytes) {
        errors.push({ filename: file.name, message: "Размер PDF превышает 100 МБ." });
        continue;
      }
      try {
        await readJson(`${libraryUrl}?${new URLSearchParams({ filename: file.name })}`, {
          method: "POST",
          headers: { "Content-Type": "application/pdf" },
          body: file,
        });
        count += 1;
      } catch (error) {
        errors.push({ filename: file.name, message: error.message });
      }
    }
    if (count) library.retry();
    setUploaded(count);
    setUploadErrors(errors);
    setUploading(false);
  }

  return (
    <section hidden={hidden} aria-labelledby="library-title">
      <header className="section-heading">
        <h1 id="library-title" tabIndex={-1}>Библиотека</h1>
        <button className="button primary upload-button" type="button" disabled={uploading}
          aria-label={uploading ? "Добавление файлов PDF" : "Добавить файлы PDF"}
          title={uploading ? "Добавление файлов PDF" : "Добавить файлы PDF"} onClick={() => fileInput.current.click()}>
          {uploading ? (
            <svg className="upload-spinner" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
              <path d="M20 12a8 8 0 1 1-3-6.25" /><path d="M17 3v3h3" />
            </svg>
          ) : (
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 16V4m-4 4 4-4 4 4M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3" />
            </svg>
          )}
        </button>
        <input ref={fileInput} type="file" accept=".pdf,application/pdf" multiple hidden onChange={addFiles} />
      </header>
      {uploading && <p className="list-notice" role="status">Добавляю PDF-файлы…</p>}
      {uploaded > 0 && <p className="list-notice" role="status">Добавлено PDF-файлов: {uploaded}</p>}
      {uploadErrors.map(({ filename, message }, index) => (
        <RequestError key={index} message={`${filename} — ${message}`} />
      ))}
      {library.error && <RequestError message={library.error} retry={library.retry} />}
      {!library.error && !library.data && <p className="empty surface" role="status">Загружаю библиотеку…</p>}
      {request?.error && <RequestError message={request.error} />}
      {request?.pending && <p className="empty surface" role="status">Ищу по библиотеке…</p>}
      {showAnswer && (
        <section className="surface library-answer" aria-label="Результат поиска">
          <Answer result={result} showDocumentTitle />
        </section>
      )}
      {result?.status === "choose_document" && <p className="list-notice" role="status">{result.message}</p>}
      {noMatches && !showAnswer && <p className="empty surface" role="status">По этому запросу документы не найдены.</p>}
      {library.data?.length === 0 && !request?.pending && !shown.length && (
        <p className="empty surface" role="status">В локальной библиотеке пока нет документов.</p>
      )}
      {rubrics?.length > 0 && documents.length > 0 && (
        <div className="actions">
          <label htmlFor="rubric-filter">Фильтр по рубрике</label>
          <select id="rubric-filter" value={rubricFilter} onChange={(event) => setRubricFilter(event.target.value)}>
            <option value="*">Все рубрики</option>
            {rubrics.map((rubric) => <option key={rubric.id} value={rubric.id}>{rubric.title}</option>)}
            <option value="">Без рубрики</option>
          </select>
        </div>
      )}
      {(request || rubrics?.length > 0) && groups.map((group) => (
        <section key={group.id} className="document-group">
          {rubrics?.length > 0 && <h2>{group.title}</h2>}
          <Registry documents={group.documents} />
        </section>
      ))}
      {rubricFilter !== "*" && shown.length > 0 && !groups.length && (
        <p className="empty surface">В этой рубрике нет подходящих документов.</p>
      )}
      <Completeness documents={documents} readJson={readJson} />
      {rubricControls}
    </section>
  );
}

function App() {
  const [page, setPage] = useState(readPage);
  const [hasOpenedDocument, setHasOpenedDocument] = useState(false);
  const [allowModel, setAllowModel] = useState(false);
  const library = useResource(libraryUrl);
  const recognition = useRecognition(library.retry);
  const cases = useCases();
  const rubrics = useResource(`${libraryUrl}/rubrics`);
  const { request, reset, search } = useSearch();
  const inventory = page.section === "cases";
  const opened = page.section === "documents";
  const current = library.data?.find(({ id }) => id === page.id);
  const viewingDocument = opened && !!current;

  async function addRubric(title) {
    const rubric = await sendJson(`${libraryUrl}/rubrics`, "POST", { title });
    rubrics.setData((items) => [...items, rubric].sort((a, b) => a.title.localeCompare(b.title, "ru")));
  }

  async function assignRubric(documentId, rubricId) {
    const { rubric_id } = await sendJson(`${libraryUrl}/${documentId}/rubric`, "PUT", { rubric_id: rubricId });
    rubrics.setData((items) => items.map((item) => {
      const documentIds = item.document_ids.filter((id) => id !== documentId);
      if (item.id === rubric_id) documentIds.push(documentId);
      return { ...item, document_ids: documentIds };
    }));
  }

  function searchLibrary(question) {
    if (page.section !== "library") window.location.hash = "#/";
    search(question, allowModel);
  }

  useEffect(() => {
    function onNavigate() {
      setPage(readPage());
    }

    window.addEventListener("hashchange", onNavigate);
    return () => window.removeEventListener("hashchange", onNavigate);
  }, []);

  useLayoutEffect(() => {
    if (viewingDocument) setHasOpenedDocument(true);
    window.scrollTo(0, 0);
    if (!page.documentId) {
      document.querySelector("main > section:not([hidden]) h1")?.focus({ preventScroll: true });
    }
  }, [page.section, page.id, page.documentId, viewingDocument]);

  return (
    <div className="app-shell" data-compact={hasOpenedDocument || viewingDocument}>
      <Sidebar page={page} library={library} cases={cases} searchPending={request?.pending}
        recognition={recognition}
        onSearch={searchLibrary} onClearSearch={reset}
        allowModel={allowModel} onAllowModelChange={setAllowModel} />
      <main className="page">
        <Library library={library} request={request} hidden={inventory || opened} rubrics={rubrics.data}
          rubricControls={!inventory && !opened && (
            <RubricControls rubrics={rubrics.data} error={rubrics.error} onCreate={addRubric} />
          )} />
        {opened && current && <DocumentWorkspace key={current.id} document={current} cases={cases}
          allowModel={allowModel} recognition={recognition}
          rubricControls={<RubricControls documentTitle={current.title} rubrics={rubrics.data} error={rubrics.error}
            currentRubricId={rubrics.data?.find((rubric) => rubric.document_ids.includes(current.id))?.id}
            onCreate={addRubric} onAssign={(rubricId) => assignRubric(current.id, rubricId)} />} />}
        {opened && !current && (
          <section>
            <a className="back-link" href="#/">← В библиотеку</a>
            {library.error ? <RequestError message={library.error} retry={library.retry} /> : (
              <p className="empty surface" role="status">{library.data ? "Документ не найден." : "Загружаю документ…"}</p>
            )}
          </section>
        )}
        {inventory && <Inventory cases={cases} caseId={page.id} documentId={page.documentId} />}
      </main>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
