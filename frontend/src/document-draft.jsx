import React, { useEffect, useState } from "react";
import { freshDocuments, upload, waitForRecognition } from "./dokozavr-api.js";
import { sendJson } from "./http.js";
import { RequestError } from "./ui.jsx";

export const documentDraftApi = "/api/v1/scenarios/document-drafts";
const accept = ".pdf,.docx,.xlsx,.txt,.md,.png,.jpg,.jpeg";
const roleLabel = { reference: "К инструкции", input: "Данные для заполнения", brief: "Задание" };
const fieldLabel = {
  title: "Заголовок", basis: "Основание", points: "Пункт", "signer.name": "Имя подписанта",
  "signer.position": "Должность", date: "Дата", number: "Регистрационный номер",
};

function FileGroup({ title, files, onRemove, onUpload }) {
  return <fieldset className="draft-file-group">
    <legend>{title}</legend>
    <label>
      <span>Прикрепить файлы</span>
      <input type="file" accept={accept} multiple disabled={files.length >= 4} onChange={(event) => {
        const selected = Array.from(event.target.files);
        event.target.value = "";
        onUpload(selected);
      }} />
    </label>
    {files.length > 0 && <ul>
      {files.map((file) => <li key={file.id}>
        <span>{file.title || file.id}</span>
        <button type="button" className="button secondary" onClick={() => onRemove(file.id)}
          aria-label={`Убрать ${file.title || file.id}`}>Убрать</button>
      </li>)}
    </ul>}
  </fieldset>;
}

function DraftSources({ result }) {
  if (!result) return null;
  const { fields, passages } = result;
  const has = (key) => fields.some(({ field }) => field === key);
  const missing = ["title", "basis", "points", "signer.position", "signer.name"].filter((key) => !has(key));
  return <section className="draft-sources" aria-label="Основания черновика">
    <p role="status">Черновик заполнен. Сверьте предложенные поля с выдержками и сохраните DOCX.</p>
    {missing.length > 0 && <p>Заполните вручную поля «{missing.map((key) => fieldLabel[key]).join("», «")}».</p>}
    <details>
      <summary>Выдержки для проверки полей</summary>
      <ul>{fields.map(({ field, value, quote, fragment_id }, index) => {
        const source = passages.find(({ id }) => id === fragment_id);
        return <li key={index}>
          <strong>{fieldLabel[field]}</strong>
          <p>{value}</p>
          <blockquote>{quote}</blockquote>
          {source?.url ? <a href={source.url} target="_blank" rel="noreferrer">{source.title}</a> : <span>{source?.title}</span>}
        </li>;
      })}</ul>
    </details>
  </section>;
}

function draftInputs(files) {
  return files.map(({ id, version, sourceId, page, quote }) => ({
    id, version, source_id: sourceId, page, quote: quote?.slice(0, 500),
  }));
}

export function DocumentDraft({ template, profile, draft, onSaved, onDraft }) {
  const { inputs, setInputs, brief, setBrief } = draft;
  const [title, setTitle] = useState(profile?.title ?? "");
  const [instruction, setInstruction] = useState(profile?.instruction ?? "");
  const [references, setReferences] = useState(profile?.references ?? []);
  const [preview, setPreview] = useState(null);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [profileId, setProfileId] = useState(profile?.id ?? null);

  useEffect(() => {
    if (!profile?.references.length) return;
    let active = true;
    freshDocuments(profile.references.map(({ id }) => id)).then((cards) => {
      if (active) setReferences((files) => files.map((item) => ({
        ...item, title: cards.find(({ id }) => item.id === id)?.title,
      })));
    }).catch((failure) => {
      if (active) setError(failure.message);
    });
    return () => { active = false; };
  }, [profile]);

  const fileRefs = (files) => files.map(({ id, version }) => ({ id, version }));
  const settings = { template_id: template.id, template_version: template.version, instruction, references: fileRefs(references) };
  const request = { ...settings, brief, inputs: draftInputs(inputs),
    references: settings.references.filter(({ id }) => !inputs.some((file) => file.id === id)),
  };

  async function perform(label, action) {
    setBusy(label);
    setError("");
    setMessage("");
    try { await action(); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(""); }
  }

  async function showPreview() {
    setPreview(null);
    const pdfs = inputs.filter(({ waitForOcr }) => waitForOcr);
    let ready = inputs;
    if (pdfs.length) {
      const ids = pdfs.map(({ id }) => id);
      try {
        await waitForRecognition(ids, () => setBusy("Ожидаю распознавания PDF…"), AbortSignal.timeout(120000));
      } catch {
        throw new Error("Состояние OCR пока недоступно. Повторите предпросмотр после распознавания PDF.");
      }
      const fresh = new Map((await freshDocuments(ids)).map((file) => [file.id, file]));
      ready = inputs.map((file) => fresh.get(file.id) ?? file);
      if (ready.some(({ version }) => !version)) throw new Error("Версия PDF недоступна. Прикрепите файл заново.");
      setInputs(ready);
    }
    setPreview(await sendJson(documentDraftApi + "/preview", "POST", { ...request, inputs: draftInputs(ready) }));
  }

  function addFiles(files, current, setFiles) {
    if (!files.length) return;
    setPreview(null);
    perform("Загружаю файлы…", async () => {
      if (files.length + current.length > 4) throw new Error("В каждую группу можно прикрепить до четырёх файлов.");
      const results = await Promise.allSettled(files.map(upload));
      let ready = results.filter((item) => item.status === "fulfilled" && item.value.version).map(({ value }) => value);
      const failures = results.flatMap((item, index) => {
        if (item.status === "rejected") return [`${files[index].name} — ${item.reason.message}`];
        if (!item.value.version) return [`${files[index].name} — ${item.value.reason || "Версия файла недоступна."}`];
        return [];
      });
      const pdfIds = ready.filter(({ format }) => format === "pdf").map(({ id }) => id);
      if (pdfIds.length) {
        try {
          await waitForRecognition(pdfIds, () => setBusy("Ожидаю распознавания PDF…"), AbortSignal.timeout(120000));
          const updated = await freshDocuments(pdfIds);
          ready = ready.map((file) => updated.find(({ id }) => file.id === id) ?? file);
        } catch {
          ready = ready.filter(({ format }) => format !== "pdf");
          failures.push("Не удалось дождаться OCR. Прикрепите PDF с текстовым слоем или используйте текстовую выдержку.");
        }
      }
      setFiles([...current, ...ready.filter(({ version }) => version)]);
      if (failures.length) setError(failures.join(" "));
    });
  }

  function save() {
    perform("Сохраняю сценарий…", async () => {
      const id = profileId ?? crypto.randomUUID();
      const saved = await sendJson(`${documentDraftApi}/profiles/${id}`, "PUT", { ...settings, title: title.trim() });
      setProfileId(saved.id);
      onSaved();
      setMessage("Сценарий сохранён. Его можно выбрать при следующем запуске.");
    });
  }

  return <section className="surface draft-panel" aria-labelledby="draft-heading">
    <h2 id="draft-heading">Заполнить бланк с помощью ИИ</h2>
    <fieldset className="draft-controls" disabled={Boolean(busy)}>
      <label>Инструкция для повторных запусков
        <textarea rows={3} maxLength={1800} value={instruction} onChange={(event) => {
          setInstruction(event.target.value);
          setPreview(null);
        }} />
      </label>
      <FileGroup title="Файлы к инструкции" files={references}
        onUpload={(files) => addFiles(files, references, setReferences)}
        onRemove={(id) => { setReferences(references.filter((file) => file.id !== id)); setPreview(null); }} />
      <div className="draft-save">
        <label>Название сценария
          <input value={title} maxLength={100} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <button type="button" className="button secondary" disabled={!title.trim()} onClick={save}>Сохранить сценарий</button>
      </div>
      <label>Задание для этого документа
        <textarea rows={3} maxLength={1000} value={brief} onChange={(event) => {
          setBrief(event.target.value);
          setPreview(null);
        }} />
      </label>
      {brief.length > 1000 && <p role="status">Сократите задание до 1000 символов.</p>}
      <FileGroup title="Файлы с данными для заполнения" files={inputs}
        onUpload={(files) => addFiles(files, inputs, setInputs)}
        onRemove={(id) => { setInputs(inputs.filter((file) => file.id !== id)); setPreview(null); }} />
      <button type="button" className="button primary"
        disabled={brief.length > 1000 || (!brief.trim() && !inputs.length && !references.length)}
        onClick={() => perform("Готовлю выдержки…", showPreview)}>Показать данные для DeepSeek</button>
      {preview && <section className="draft-transfer" aria-labelledby="draft-transfer-heading">
        <h3 id="draft-transfer-heading">Данные для отправки в DeepSeek</h3>
        {preview.instruction && <p className="draft-quote">{preview.instruction}</p>}
        {preview.limits.map((limit, index) => <p key={index}>{limit}</p>)}
        <ul className="draft-passages" tabIndex={0} aria-label="Выдержки для отправки">
          {preview.passages.map((item) => <li key={item.id}>
            <strong>{roleLabel[item.role]} · {item.title}</strong>
            <blockquote className="draft-quote">{item.text}</blockquote>
          </li>)}
        </ul>
        <div className="draft-actions">
          <button type="button" className="button secondary" onClick={() => setPreview(null)}>Отмена</button>
          <button type="button" className="button primary" onClick={() => perform("Заполняю черновик…", async () => {
            const draft = await sendJson(documentDraftApi + "/generate", "POST", {
              ...request, fingerprint: preview.fingerprint, approved: true,
            });
            setResult({ fields: draft.fields, passages: preview.passages });
            setPreview(null);
            onDraft(draft.fields);
          })}>Подтвердить отправку и заполнить бланк</button>
        </div>
      </section>}
    </fieldset>
    {busy && <p role="status">{busy}</p>}
    {message && <p role="status">{message}</p>}
    {error && <RequestError message={error} />}
    <DraftSources result={result} />
  </section>;
}
