import React, { useId, useLayoutEffect, useRef, useState } from "react";

export function RubricFilter({ rubrics, value, onChange, children }) {
  const labelId = useId();
  const track = useRef(null);
  const drag = useRef(null);
  const choices = [
    { id: "*", title: "Все рубрики" },
    ...(rubrics ?? []),
    { id: "", title: "Без рубрики" },
  ];
  const selected = choices.some(({ id }) => id === value) ? value : "*";

  useLayoutEffect(() => {
    const options = track.current;
    const current = options.querySelector('[data-selected="true"]');
    function alignThumb() {
      options.style.setProperty("--rubric-thumb-top", `${current.offsetTop}px`);
      options.style.setProperty("--rubric-thumb-height", `${current.offsetHeight}px`);
    }

    alignThumb();
    const observer = new ResizeObserver(alignThumb);
    observer.observe(options);
    observer.observe(current);
    return () => observer.disconnect();
  }, [selected, rubrics]);

  function optionCenter(option) {
    return option.offsetTop + option.offsetHeight / 2;
  }

  function dragCenter(clientY) {
    const { offset, minimum, maximum } = drag.current;
    const center = clientY - track.current.getBoundingClientRect().top + offset;
    return Math.max(minimum, Math.min(maximum, center));
  }

  function updateDrag(event) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const top = dragCenter(event.clientY) - drag.current.height / 2;
    track.current.style.setProperty("--rubric-drag-top", `${top}px`);
  }

  function startDrag(event) {
    const current = event.target.closest('[data-selected="true"]');
    if (!current || event.button !== 0 || !event.isPrimary || drag.current) return;
    const options = track.current;
    const labels = options.querySelectorAll(".rubric-filter-option");
    drag.current = {
      pointerId: event.pointerId,
      offset: current.getBoundingClientRect().top + current.offsetHeight / 2 - event.clientY,
      height: current.offsetHeight,
      minimum: optionCenter(labels[0]),
      maximum: optionCenter(labels[labels.length - 1]),
    };
    event.preventDefault();
    current.querySelector("input").focus({ preventScroll: true });
    options.setPointerCapture(event.pointerId);
    options.dataset.dragging = "true";
    updateDrag(event);
  }

  function cancelDrag() {
    if (!drag.current) return;
    const { pointerId } = drag.current;
    const options = track.current;
    drag.current = null;
    delete options.dataset.dragging;
    options.style.removeProperty("--rubric-drag-top");
    if (options.hasPointerCapture(pointerId)) options.releasePointerCapture(pointerId);
  }

  function finishDrag(event) {
    if (drag.current?.pointerId !== event.pointerId) return;
    const center = dragCenter(event.clientY);
    const labels = Array.from(track.current.querySelectorAll(".rubric-filter-option"));
    const nearest = labels.reduce((best, option) =>
      Math.abs(optionCenter(option) - center) < Math.abs(optionCenter(best) - center) ? option : best,
    );
    const input = nearest.querySelector("input");
    cancelDrag();
    input.focus({ preventScroll: true });
    if (input.value !== selected) onChange(input.value);
  }

  function cancelPointer(event) {
    if (drag.current?.pointerId === event.pointerId) cancelDrag();
  }

  return (
    <details className="drawer-filter" onToggle={(event) => {
      if (!event.currentTarget.open) cancelDrag();
    }} onKeyDown={(event) => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.stopPropagation();
      cancelDrag();
      event.currentTarget.open = false;
      event.currentTarget.querySelector("summary").focus();
    }}>
      <summary aria-label="Фильтр по рубрике" title="Фильтр по рубрике" data-active={value !== "*"}>
        {children}
      </summary>
      <div className="rubric-filter-panel">
        <h2 id={labelId}>Фильтр по рубрике</h2>
        <div className="rubric-filter-scroll">
          <div className="rubric-filter-options" role="radiogroup" aria-labelledby={labelId} ref={track}
            onPointerDown={startDrag} onPointerMove={updateDrag} onPointerUp={finishDrag}
            onPointerCancel={cancelPointer} onLostPointerCapture={cancelPointer}>
            <span className="rubric-filter-thumb" aria-hidden="true" />
            {choices.map(({ id, title }) => (
              <label className="rubric-filter-option" key={id} data-selected={id === selected}>
                <input type="radio" name={labelId} value={id} checked={id === selected} onChange={() => onChange(id)} />
                <span>{title}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </details>
  );
}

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
