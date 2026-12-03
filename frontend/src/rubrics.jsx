import React, { useState } from "react";

export function RubricControls({ currentRubricId, rubrics, error, onCreate, onAssign }) {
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
    <div className="rubric-controls">
      {error && <p className="request-error" role="alert">{error}</p>}
      {!rubrics && !error && <p className="muted" role="status">Загружаю рубрики…</p>}
      {rubrics && (
        <>
          <form className="rubric-form" onSubmit={(event) => save(event, async () => {
            await onAssign(selectedRubricId || null);
            setChoice(null);
          }, "Рубрика документа обновлена.")}>
            <label className="control-label" htmlFor="document-rubric">Рубрика документа</label>
            <select id="document-rubric" value={selectedRubricId} disabled={pending}
              onChange={(event) => setChoice(event.target.value)}>
              <option value="">Без рубрики</option>
              {rubrics.map((rubric) => <option key={rubric.id} value={rubric.id}>{rubric.title}</option>)}
            </select>
            <button className="button primary" type="submit" disabled={pending || selectedRubricId === (currentRubricId ?? "")}>
              Сохранить рубрику
            </button>
          </form>
          <form className="rubric-form" onSubmit={(event) => save(event, async () => {
            await onCreate(title.trim());
            setTitle("");
          }, "Рубрика добавлена.")}>
            <label className="control-label" htmlFor="new-rubric">Новая рубрика</label>
            <input id="new-rubric" value={title} onChange={(event) => setTitle(event.target.value)}
              maxLength={120} required disabled={pending} />
            <button className="button secondary" type="submit" disabled={pending || !title.trim()}>Добавить рубрику</button>
          </form>
          {notice && <p className={notice.error ? "request-error" : "success"} role={notice.error ? "alert" : "status"}>{notice.message}</p>}
        </>
      )}
    </div>
  );
}
