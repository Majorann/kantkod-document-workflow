import React, { useState } from "react";

export function RubricControls({ documentTitle, currentRubricId, rubrics, error, onCreate, onAssign }) {
  const [title, setTitle] = useState("");
  const [choice, setChoice] = useState(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState(null);
  const selectedRubricId = choice ?? currentRubricId ?? "";

  async function save(event, change, message) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setNotice(null);
    try {
      await change();
      setNotice({ message });
    } catch (error) {
      setNotice({ message: error.message, error: true });
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label="Рубрики">
      <h2>Рубрики</h2>
      {error && <p role="alert">{error}</p>}
      {!rubrics && !error && <p role="status">Загружаю рубрики…</p>}
      {rubrics && (
        <div className="surface card">
          {documentTitle && (
            <form onSubmit={(event) => save(event, async () => {
              await onAssign(selectedRubricId || null);
              setChoice(null);
            }, "Рубрика документа обновлена.")}>
              <p>{documentTitle}</p>
              <div className="actions">
                <label htmlFor="document-rubric">Рубрика документа</label>
                <select id="document-rubric" value={selectedRubricId} disabled={pending}
                  onChange={(event) => setChoice(event.target.value)}>
                  <option value="">Без рубрики</option>
                  {rubrics.map((rubric) => <option key={rubric.id} value={rubric.id}>{rubric.title}</option>)}
                </select>
                <button className="button primary" type="submit" disabled={pending || selectedRubricId === (currentRubricId ?? "")}>
                  Сохранить рубрику
                </button>
              </div>
            </form>
          )}
          <form className="actions" onSubmit={(event) => save(event, async () => {
            await onCreate(title.trim());
            setTitle("");
          }, "Рубрика добавлена.")}>
            <label htmlFor="new-rubric">Новая рубрика</label>
            <input id="new-rubric" value={title} onChange={(event) => setTitle(event.target.value)}
              maxLength={120} required disabled={pending} />
            <button className="button primary" type="submit" disabled={pending || !title.trim()}>Добавить рубрику</button>
          </form>
          {notice && <p role={notice.error ? "alert" : "status"}>{notice.message}</p>}
        </div>
      )}
    </section>
  );
}

export function groupDocuments(documents, rubrics, rubricsByDocument) {
  const groups = new Map(rubrics.map((rubric) => [rubric.id, { ...rubric, documents: [] }]));
  const unassigned = { id: "", title: "Без рубрики", documents: [] };
  for (const document of documents) {
    const group = groups.get(rubricsByDocument.get(document.id)?.id) ?? unassigned;
    group.documents.push(document);
  }
  return [...groups.values(), unassigned].filter((group) => group.documents.length > 0);
}
