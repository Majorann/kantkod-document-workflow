import React, { useEffect, useLayoutEffect, useState } from "react";
import { CaseEditor, Inventory, useCases } from "./cases.jsx";
import { useChatHistory } from "./chat-history.js";
import { Completeness } from "./completeness.jsx";
import { DocumentWorkspace } from "./document.jsx";
import { PackageCheck } from "./package-check.jsx";
import { Templates } from "./templates.jsx";
import { RubricControls } from "./rubrics.jsx";
import { SearchChat } from "./search-chat.jsx";
import { Sidebar } from "./sidebar.jsx";
import { inventoryUrl, libraryUrl, RequestError, searchUrl, sendJson, useResource } from "./ui.jsx";
import "./style.css";

function readPage() {
  const [section, id, itemId] = window.location.hash.slice(2).split("/");
  if (section === "documents" && id) {
    return itemId === "completeness" ? { section, id, tab: itemId } : { section, id, chatId: itemId };
  }
  if (section === "cases") return { section, id, documentId: itemId };
  if (["completeness", "package-check", "templates"].includes(section)) return { section };
  return { section: section === "library" ? "library" : "search", id };
}

export function LegacyWorkspace({ library, recognition }) {
  const [page, setPage] = useState(readPage);
  const [lastThreadId, setLastThreadId] = useState(null);
  const [hasOpenedDocument, setHasOpenedDocument] = useState(false);
  const [allowModel, setAllowModel] = useState(false);
  const [rubricFilter, setRubricFilter] = useState("*");
  const [caseEditor, setCaseEditor] = useState(null);
  const chats = useChatHistory();
  const cases = useCases(library);
  const rubrics = useResource(`${libraryUrl}/rubrics`);
  const inventory = page.section === "cases";
  const checking = page.section === "completeness";
  const opened = page.section === "documents";
  const checkingPackage = page.section === "package-check";
  const creating = page.section === "templates";
  const browsing = !inventory && !opened && !checking && !checkingPackage && !creating;
  const threadId = browsing ? page.id ?? null : lastThreadId;
  const current = library.data?.find(({ id }) => id === page.id);
  const viewingDocument = opened && !!current;

  function openCase(caseId) {
    window.location.hash = inventoryUrl(caseId);
  }

  function onCaseSaved(caseId, editor) {
    setCaseEditor(null);
    if (!editor.id) {
      openCase(caseId);
      cases.attach(caseId, editor);
    }
  }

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
    if (!browsing && !page.documentId) {
      document.querySelector("main > section:not([hidden]) h1")?.focus({ preventScroll: true });
    }
  }, [browsing, page.section, page.id, page.documentId, viewingDocument]);

  useEffect(() => {
    if (browsing) setLastThreadId(threadId);
  }, [browsing, threadId]);

  return (
    <div className="app-shell" data-compact={page.section === "search" || hasOpenedDocument || viewingDocument}>
      <Sidebar page={page} threadId={threadId} library={library} cases={cases} chats={chats}
        recognition={recognition}
        rubrics={rubrics.data} onRubricsRefresh={rubrics.retry} rubricFilter={rubricFilter} onRubricFilterChange={setRubricFilter}
        onCreateCase={setCaseEditor} onDropCase={(id, contents) => { openCase(id); cases.attach(id, contents); }}
        allowModel={allowModel} onAllowModelChange={setAllowModel} />
      <main className={browsing ? "page search-page" : "page"}>
        <SearchChat active={browsing} threadId={threadId} chats={chats} library={library} cases={cases} rubrics={rubrics}
          allowModel={allowModel} onCreate={(id) => { window.location.hash = searchUrl(id, page.section); }} />
        {opened && current && <DocumentWorkspace key={`${current.id}/${page.tab ?? ""}`}
          document={current} documents={library.data} cases={cases} allowModel={allowModel} initialTab={page.tab}
          recognition={recognition} chats={chats} chatId={page.chatId}
          rubricControls={<RubricControls rubrics={rubrics.data} error={rubrics.error}
            currentRubricId={rubrics.data?.find((rubric) => rubric.document_ids.includes(current.id))?.id}
            onCreate={addRubric} onAssign={(rubricId) => assignRubric(current.id, rubricId)} />} />}
        {opened && !current && (
          <section>
            <a className="back-link" href={searchUrl(threadId, "library")}>← В библиотеку</a>
            {library.error ? <RequestError message={library.error} retry={library.retry} /> : (
              <p className="empty surface" role="status">{library.data ? "Документ не найден." : "Загружаю документ…"}</p>
            )}
          </section>
        )}
        {inventory && <Inventory cases={cases} caseId={page.id} documentId={page.documentId}
          library={library} recognition={recognition} chats={chats} onEdit={setCaseEditor} />}
        {checking && <Completeness documents={library.data ?? []} recognition={recognition} allowModel={allowModel} />}
        {checkingPackage && <PackageCheck library={library} recognition={recognition} />}
        {creating && <Templates />}
      </main>
      {caseEditor && <CaseEditor editor={caseEditor} cases={cases} chats={chats}
        onClose={() => setCaseEditor(null)} onSaved={onCaseSaved} />}
    </div>
  );
}
