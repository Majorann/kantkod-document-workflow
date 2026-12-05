import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Templates } from "./templates.jsx";
import { freshDocuments, searchLibrary } from "./dokozavr-api.js";
import { draftReferenceNumber } from "./document-draft-entry.js";

function DraftDialog({ dialog, sources, brief, signal }) {
  const number = sources.length ? null : draftReferenceNumber(brief);
  const [context, setContext] = useState(sources.length || number ? null : { files: [], notices: [] });

  useEffect(() => {
    if (!sources.length && !number) return;
    async function prepare() {
      const byId = new Map();
      const notices = [];
      for (const source of sources) {
        if (source.id && !byId.has(source.id)) byId.set(source.id, source);
      }
      if (number) {
        try {
          const result = await searchLibrary(number, false, undefined, signal);
          if (result.status === "found" && result.documents.length === 1) {
            const [file] = result.documents;
            byId.set(file.id, file);
          } else {
            notices.push(`Не удалось однозначно выбрать документ ${number}. Прикрепите нужный источник.`);
          }
        } catch {
          notices.push(`Поиск документа ${number} недоступен. Прикрепите нужный источник.`);
        }
      }
      const selected = [...byId.values()].slice(0, 4);
      if (byId.size > selected.length) notices.push("В черновик добавлены первые четыре документа.");
      const results = await Promise.allSettled(selected.map(({ id }) => freshDocuments([id], signal)));
      if (signal.aborted) return;
      const files = [];
      for (const [index, response] of results.entries()) {
        const source = selected[index];
        const card = response.status === "fulfilled" ? response.value[0] : null;
        if (!card?.version || (!source.waitForOcr && source.version && source.version !== card.version)) {
          notices.push(`«${source.title || source.id}» недоступен или изменился. Выберите его заново.`);
          continue;
        }
        files.push({ ...card, sourceId: source.sourceId, page: source.page, quote: source.quote, waitForOcr: source.waitForOcr });
      }
      setContext({ files, notices });
    }
    prepare();
  }, [number, sources, signal]);

  return <>
    <header className="document-draft-dialog-header">
      <h1>Создать документ</h1>
      <button className="button secondary" type="button" autoFocus onClick={() => dialog.close()}>Закрыть</button>
    </header>
    <div className="document-draft-dialog-body">
      {context ? <Templates initialInputs={context.files} initialBrief={brief} notices={context.notices} />
        : <p role="status">Загружаю документы…</p>}
    </div>
  </>;
}

export function mountDocumentDraft(dialog, sources, brief, signal) {
  const root = createRoot(dialog);
  signal.addEventListener("abort", () => root.unmount(), { once: true });
  root.render(<DraftDialog dialog={dialog} sources={sources} brief={brief} signal={signal} />);
}
