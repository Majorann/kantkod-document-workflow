import React, { useEffect, useRef, useState } from "react";
import { RequestError, useResource } from "./ui.jsx";
import { DocumentDraft, documentDraftApi } from "./document-draft.jsx";
import "./document-draft.css";

const templatesUrl = "/api/v1/templates";
const docxType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const validationMessages = {
  missing: "Заполните поле.",
  string_too_short: "Заполните поле.",
  too_short: "Добавьте хотя бы один пункт.",
  date_from_datetime_parsing: "Укажите корректную дату.",
  date_parsing: "Укажите корректную дату.",
};

function resolveField(field, definitions) {
  const shape = field.anyOf?.find((option) => option.type !== "null") ?? field;
  const reference = shape.$ref?.split("/").at(-1);
  return { ...definitions[reference], ...shape, ...field };
}

function readForm(schema, definitions, data, prefix = []) {
  const values = {};
  for (const [key, property] of Object.entries(schema.properties)) {
    const field = resolveField(property, definitions);
    const path = [...prefix, key];
    const name = path.join(".");
    if (field.type === "array") values[key] = data.getAll(name);
    else if (field.type === "object") values[key] = readForm(field, definitions, data, path);
    else if (data.get(name) || schema.required?.includes(key)) values[key] = data.get(name);
  }
  return values;
}

function FieldError({ name, message }) {
  return message ? <p className="template-field-error" id={`${name}-error`}>{message}</p> : null;
}

function errorAttributes(name, message) {
  return message ? { "aria-invalid": true, "aria-describedby": `${name}-error` } : {};
}

function PointsField({ field, name, errors, required, defaults }) {
  const minimum = field.minItems ?? 0;
  const [rows, setRows] = useState(() => Array.from({ length: Math.max(minimum, defaults.length, 1) }, (_, index) => index));
  const nextRow = useRef(rows.length);

  return (
    <fieldset className="template-field">
      <legend>{field.title}{required ? " *" : ""}</legend>
      <FieldError name={name} message={errors[name]} />
      {rows.map((row, index) => {
        const key = `${name}.${index}`;
        return (
          <div className="template-point" key={row}>
            <label htmlFor={key}>Пункт {index + 1}</label>
            <textarea name={name} id={key} rows={2} required={required} defaultValue={defaults[row] ?? ""}
              {...errorAttributes(key, errors[key])} />
            <FieldError name={key} message={errors[key]} />
            {rows.length > minimum && <button className="button secondary" type="button"
              onClick={() => setRows((current) => current.filter((value) => value !== row))}
              aria-label={`Удалить пункт ${index + 1}`}>Удалить</button>}
          </div>
        );
      })}
      <button className="button secondary" type="button" onClick={() => {
        const row = nextRow.current++;
        setRows((current) => [...current, row]);
      }}>Добавить пункт</button>
    </fieldset>
  );
}

function FormFields({ schema, definitions, errors, defaults, prefix = [] }) {
  return Object.entries(schema.properties).map(([key, property]) => {
    const field = resolveField(property, definitions);
    const path = [...prefix, key];
    const name = path.join(".");
    const required = schema.required?.includes(key);
    if (field.type === "array") {
      return <PointsField key={name} field={field} name={name} errors={errors} required={required}
        defaults={defaults[name] ?? []} />;
    }
    if (field.type === "object") {
      return (
        <fieldset className="template-field" key={name}>
          <legend>{field.title}</legend>
          <FieldError name={name} message={errors[name]} />
          <div className="case-fields-row">
            <FormFields schema={field} definitions={definitions} errors={errors} defaults={defaults} prefix={path} />
          </div>
        </fieldset>
      );
    }
    return (
      <div className="template-field" key={name}>
        <label htmlFor={name}>{field.title}{required ? " *" : ""}</label>
        {field.multiline ? <textarea id={name} name={name} rows={3} required={required} defaultValue={defaults[name] ?? ""}
          {...errorAttributes(name, errors[name])} /> :
          <input id={name} name={name} type={field.format === "date" ? "date" : "text"} required={required} defaultValue={defaults[name] ?? ""}
            {...errorAttributes(name, errors[name])} />}
        <FieldError name={name} message={errors[name]} />
      </div>
    );
  });
}

function TemplateForm({ template, defaults }) {
  const endpoint = `${templatesUrl}/${encodeURIComponent(template.id)}/versions/${encodeURIComponent(template.version)}`;
  const schema = useResource(endpoint);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState("");
  const [downloaded, setDownloaded] = useState(false);
  const [pending, setPending] = useState(false);
  const request = useRef(null);
  const definitions = schema.data?.$defs ?? {};

  useEffect(() => () => request.current?.abort(), []);

  async function download(event) {
    event.preventDefault();
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setErrors({});
    setMessage("");
    setDownloaded(false);
    const unavailable = "Не удалось скачать DOCX. Попробуйте ещё раз.";
    try {
      const body = readForm(schema.data, definitions, new FormData(event.currentTarget));
      const response = await fetch(`${endpoint}/render`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      }).catch(() => { throw new Error(unavailable); });
      if (!response.ok) {
        const failure = await response.json().catch(() => null);
        if (response.status === 422 && Array.isArray(failure?.detail)) {
          setErrors(Object.fromEntries(failure.detail.map(({ loc, type, msg }) => [
            loc.slice(1).join("."), validationMessages[type] ?? msg.replace(/^Value error, /, ""),
          ])));
          setMessage("Проверьте выделенные поля.");
          return;
        }
        throw new Error(typeof failure?.detail === "string" ? failure.detail : unavailable);
      }
      if (!response.headers.get("Content-Type")?.startsWith(docxType)) throw new Error(unavailable);
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = response.headers.get("Content-Disposition")?.match(/filename="([^"]+)"/i)?.[1]
        ?? `${template.id}-${template.version}.docx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded(true);
    } catch (failure) {
      if (!controller.signal.aborted) setMessage(failure.message);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  if (schema.error) return <RequestError message={schema.error} retry={schema.retry} />;
  if (!schema.data) return <p className="muted" role="status">Загружаю форму…</p>;

  return (
    <form className="surface template-form case-fields" onSubmit={download} noValidate>
      <header className="template-form-heading">
        <h2>{template.title}</h2>
        <p className="meta-label">Версия {template.version}</p>
        {template.demo && <p className="muted">Демонстрационный бланк.</p>}
      </header>
      <FormFields schema={schema.data} definitions={definitions} errors={errors} defaults={defaults} />
      <div className="template-actions">
        <button className="button primary" type="submit" disabled={pending}>
          {pending ? "Подготавливаю DOCX…" : "Скачать DOCX"}
        </button>
        {downloaded && <span className="muted" role="status">Скачивание началось.</span>}
      </div>
      {message && <RequestError message={errors[""] ?? message} />}
    </form>
  );
}

function TemplateSession({ template, profile, draft, onSaved, aiAvailable }) {
  const [proposal, setProposal] = useState({ revision: 0, defaults: {} });

  function applyDraft(fields) {
    const defaults = { points: [] };
    for (const { field, value } of fields) {
      if (field === "points") defaults.points.push(value);
      else defaults[field] = value;
    }
    setProposal((current) => ({ revision: current.revision + 1, defaults }));
  }

  return <>
    {aiAvailable && <DocumentDraft template={template} profile={profile} draft={draft}
      onSaved={onSaved} onDraft={applyDraft} />}
    <TemplateForm key={proposal.revision} template={template} defaults={proposal.defaults} />
  </>;
}

export function Templates({ initialInputs, initialBrief, notices }) {
  const catalog = useResource(templatesUrl);
  const profiles = useResource(documentDraftApi + "/profiles");
  const [choice, setChoice] = useState(null);
  const [inputs, setInputs] = useState(initialInputs);
  const [brief, setBrief] = useState(initialBrief);
  const saved = profiles.data?.find(({ id }) => id === choice?.profile?.id);
  const profile = choice?.profile;
  const template = profile
    ? { ...catalog.data?.find(({ id }) => id === profile.template_id),
        id: profile.template_id, version: profile.template_version }
    : choice?.template;

  return (
    <section className="templates-page">
      {initialInputs.length > 0 && <p>Добавлено документов для заполнения: {initialInputs.length}.</p>}
      {notices.map((notice, index) => <p role="status" key={index}>{notice}</p>)}
      {catalog.error && <RequestError message={catalog.error} retry={catalog.retry} />}
      {!catalog.data && !catalog.error && <p className="muted" role="status">Загружаю бланки…</p>}
      {catalog.data?.length === 0 && <p className="empty surface" role="status">В каталоге пока нет бланков.</p>}
      {profiles.error && <RequestError message={profiles.error === "Not Found"
        ? "Запущенный сервер поддерживает ручное заполнение. Перезапустите Докозавр для запуска ИИ и сохранения сценариев."
        : profiles.error} retry={profiles.retry} />}
      {profiles.data?.length > 0 && <label className="draft-profile-select">
        Сохранённый сценарий создания
        <select value={saved?.id ?? ""} onChange={(event) => {
          const item = profiles.data.find(({ id }) => id === event.target.value);
          setChoice(item ? { profile: item } : null);
        }}>
          <option value="">Выбрать бланк вручную</option>
          {profiles.data.map((item) => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select>
      </label>}
      {catalog.data?.length > 0 && (
        <div className="template-selector" role="group" aria-label="Бланк документа">
          {catalog.data.map((item) => (
            <button type="button" className="button secondary" key={item.id}
              aria-pressed={!profile && template?.id === item.id && template.version === item.version}
              onClick={() => setChoice({ template: item })}>{item.title}</button>
          ))}
        </div>
      )}
      {template && <TemplateSession key={profile?.id ?? `${template.id}/${template.version}`}
        template={template} profile={profile} draft={{ inputs, setInputs, brief, setBrief }}
        onSaved={profiles.retry} aiAvailable={profiles.error !== "Not Found"} />}
    </section>
  );
}
