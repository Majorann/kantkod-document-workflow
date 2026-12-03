import React, { useEffect, useRef, useState } from "react";
import {
  DocumentDate, documentUrl, inventoryUrl, libraryUrl, PdfLink, RequestError, sendJson, useResource,
} from "./ui.jsx";

export function useCases() {
  const cases = useResource(`${libraryUrl}/cases`);
  const inFlight = useRef(new Set());
  const [pendingIds, setPendingIds] = useState([]);

  async function assign(document, selectedCaseId) {
    const pending = inFlight.current;
    if (pending.has(document.id)) return;
    pending.add(document.id);
    setPendingIds([...pending]);

    try {
      const { case_id: caseId } = await sendJson(`${libraryUrl}/${encodeURIComponent(document.id)}/case`, "PUT", {
        case_id: selectedCaseId,
      });
      cases.setData((list) => list.map((item) => {
        const alreadyListed = item.documents.some(({ id }) => id === document.id);
        if (item.id === caseId && !alreadyListed) return { ...item, documents: [...item.documents, document] };
        if (item.id !== caseId && alreadyListed) {
          return { ...item, documents: item.documents.filter(({ id }) => id !== document.id) };
        }
        return item;
      }));
      return true;
    } finally {
      pending.delete(document.id);
      setPendingIds([...pending]);
    }
  }

  return { ...cases, pendingIds, assign };
}

export function Filing({ document, cases }) {
  const [choice, setChoice] = useState("");
  const [notice, setNotice] = useState(null);
  const saving = cases.pendingIds.includes(document.id);
  const list = cases.data ?? [];
  const current = list.find((item) => item.documents.some(({ id }) => id === document.id));
  const selected = list.find((item) => item.id === (choice || current?.id));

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

export function Inventory({ cases, caseId, documentId }) {
  const list = cases.data ?? [];
  const selected = list.find(({ id }) => id === caseId) ?? list[0];
  const hasDocuments = list.some((item) => item.documents.length > 0);
  const highlighted = useRef(null);

  useEffect(() => {
    if (highlighted.current) {
      highlighted.current.focus({ preventScroll: true });
      highlighted.current.scrollIntoView({ block: "nearest" });
    }
  }, [selected?.id, documentId]);

  return (
    <section>
      <header className="section-heading">
        <h1 tabIndex={-1}>Дела и опись</h1>
        {hasDocuments ? (
          <a className="button primary" href={`${libraryUrl}/archive`} download>Скачать общий архив ZIP</a>
        ) : (
          <button type="button" className="button primary" disabled>Скачать общий архив ZIP</button>
        )}
      </header>
      {cases.error && <RequestError message={cases.error} retry={cases.retry} />}
      {!cases.error && !cases.data && <p className="empty surface" role="status">Загружаю опись…</p>}
      {cases.data?.length === 0 && (
        <p className="empty surface" role="status">В номенклатуре пока нет доступных дел.</p>
      )}
      {selected && !hasDocuments && (
        <p className="empty surface" role="status">Подтвердите дело во вкладке «Дело» открытого документа, чтобы он появился в описи.</p>
      )}
      {selected && (
          <section className="surface inventory-sheet">
            <header>
              <span className="eyebrow">Дело {selected.index}</span>
              <h2>{selected.title}</h2>
              <p className="meta-label">Срок хранения · {selected.retention}</p>
            </header>
            {selected.documents.length > 0 ? (
              <ul className="inventory-documents" aria-label="Подтверждённые документы">
                {selected.documents.map((document) => {
                  const isHighlighted = document.id === documentId;
                  return (
                    <li key={document.id} className={isHighlighted ? "highlighted" : undefined}
                      ref={isHighlighted ? highlighted : null} tabIndex={isHighlighted ? -1 : undefined}
                      aria-current={isHighlighted ? "true" : undefined}>
                      <div>
                        <a className="document-link" href={documentUrl(document.id)}>{document.title}</a>
                        <div className="metadata">
                          {document.number && <span>№ {document.number}</span>}
                          {document.date && <DocumentDate date={document.date} />}
                        </div>
                      </div>
                      <PdfLink className="text-link" href={document.pdf_url}>Открыть PDF</PdfLink>
                    </li>
                  );
                })}
              </ul>
            ) : <p className="muted">{hasDocuments ? "В этом деле пока нет подтверждённых документов." : "Нет подтверждённых документов."}</p>}
          </section>
      )}
    </section>
  );
}
