import React, { useEffect, useRef, useState } from "react";
import { DocumentStatus } from "./document-status.jsx";
import { PackageSpelling } from "./package-spelling.jsx";
import {
  DocumentDate, pdfLabel, pdfPage, PdfLink, RequestError, sendJson, uploadPdf,
} from "./ui.jsx";
import "./package-check.css";

const endpoint = "/api/v1/package-report";
const amendedActLabel = "Изменяемый акт";
const nextStepOrder = { mentioned: 0, needs_review: 1, matched: 2 };
const findingLabels = { mismatch: "Расхождение", needs_review: "Нужна сверка" };
const linkLabels = { matched: "Найдена связь", mentioned: "Упоминание", needs_review: "Нужна сверка" };
const coverageLabels = { checked: "Текст на всех страницах", partial: "OCR неполный", not_checked: "OCR недоступен" };
const modelLabels = { completed: "Выполнен", not_enabled: "Не включён", unavailable: "Недоступен" };
const deadlineLabels = { match: "Срок совпадает", mismatch: "Сроки расходятся", needs_review: "Нужна сверка", not_checked: "Нужна сверка" };
const checklistLabels = {
  found: "Найдено в тексте",
  verified: "Проверено",
  mismatch: "Расхождение",
  candidate: "Есть замечания для сверки",
  not_found: "Шаблоны без совпадений",
  needs_review: "Нужна сверка",
};

const checklistTones = {
  verified: "pass",
  mismatch: "mismatch",
  candidate: "needs_review",
  needs_review: "needs_review",
};

function PackageFile({ document, coverage, recognition, disabled, onReplace }) {
  const { active, queued, pending, error } = recognition.forDocument(document.id);
  const busy = active || queued || pending;
  const title = pdfLabel(document.title);
  const picker = useRef(null);

  return (
    <li className="package-file">
      <div className="inventory-document-info">
        <h3>{title}</h3>
        {(document.number || document.date) && (
          <div className="metadata">
            {document.number && <span>№ {document.number}</span>}
            {document.date && <DocumentDate date={document.date} />}
          </div>
        )}
        <div className="document-status-row" role="status">
          {active ? "Распознаю PDF…" : busy ? "В очереди OCR" : <DocumentStatus document={document} />}
        </div>
        {coverage && <p className="muted">
          {coverageLabels[coverage.state]}.
          {coverage.total_pages !== null && " Страниц с текстом: " + coverage.text_pages + " из " + coverage.total_pages + "."}
          {" " + coverage.reason}
        </p>}
        {error && !busy && <RequestError message={error} retry={() => recognition.start(document.id)} />}
      </div>
      <div className="actions">
        <input ref={picker} type="file" accept=".pdf,application/pdf" hidden onChange={(event) => {
          const file = event.currentTarget.files[0];
          event.currentTarget.value = "";
          if (file) onReplace([file], document.id);
        }} />
        <PdfLink className="text-link" href={document.pdf_url}>Открыть PDF</PdfLink>
        <button type="button" className="button secondary" disabled={disabled}
          aria-label={"Заменить PDF " + title} onClick={() => picker.current?.click()}>
          Заменить PDF
        </button>
      </div>
    </li>
  );
}

function SavedFiles({ documents, disabled, onAdd }) {
  if (!documents.length) return null;
  return (
    <details className="package-saved">
      <summary>Выбрать ранее загруженный PDF</summary>
      <div className="package-saved-files">
        <label className="control-label" htmlFor="package-saved-file">Сохранённые PDF</label>
        <select id="package-saved-file" value="" disabled={disabled}
          onChange={(event) => onAdd(documents.find(({ id }) => id === event.target.value))}>
          <option value="">Выберите файл</option>
          {documents.map(({ id, title }) => <option key={id} value={id}>{pdfLabel(title)}</option>)}
        </select>
      </div>
    </details>
  );
}

function Citations({ evidence, showLinks = true }) {
  return (
    <div className="package-columns">
      {evidence.map((source, index) => (
        <div className="source package-evidence" key={source.fragment_id + "-" + index}>
          <p className="source-label">{pdfLabel(source.title)} · стр. {source.page}</p>
          <blockquote>{source.quote}</blockquote>
          {showLinks && <PdfLink href={pdfPage(source)} className="button secondary">Открыть стр. {source.page}</PdfLink>}
        </div>
      ))}
    </div>
  );
}

function ChecklistDocument({ document, bases, expanded }) {
  const grouped = new Map();
  for (const check of document.checks) {
    if (!grouped.has(check.group)) grouped.set(check.group, []);
    grouped.get(check.group).push(check);
  }
  return (
    <details className="checklist-document" open={expanded || undefined}>
      <summary>
        {pdfLabel(document.title)} · {document.total_pages === null
          ? "охват PDF неизвестен" : document.text_pages + " из " + document.total_pages + " страниц с текстом"}
      </summary>
      <div className="package-relationship-content">
        {[...grouped].map(([group, checks]) => (
          <details className="checklist-group" key={group}>
            <summary>{group}</summary>
            <div className="package-relationship-content">
              {checks.map((check) => (
                <details className="checklist-row" key={check.id}>
                  <summary>
                    {check.id}. {check.title} · <span className={"check-status " + (checklistTones[check.status] ?? "")}>
                      {checklistLabels[check.status]}
                    </span>
                  </summary>
                  <div className="package-relationship-content">
                    <p>{check.reason}</p>
                    {check.evidence.length > 0 && <Citations evidence={check.evidence} />}
                    {check.basis_ids.length > 0 && (
                      <ul className="checklist-bases" aria-label="Источники для сверки">
                        {check.basis_ids.map((id) => (
                          <li key={id}><a href={bases[id].url} target="_blank" rel="noreferrer">{bases[id].title}</a></li>
                        ))}
                      </ul>
                    )}
                  </div>
                </details>
              ))}
            </div>
          </details>
        ))}
      </div>
    </details>
  );
}

function DocumentChecklist({ ids }) {
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    sendJson("/api/v1/document-checklist", "POST", { document_ids: JSON.parse(ids) }, request.signal)
      .then((report) => { if (!request.signal.aborted) setResult(report); })
      .catch((failure) => { if (!request.signal.aborted) setError(failure.message); });
    return () => request.abort();
  }, [ids, attempt]);

  return (
    <section className="surface card package-result" aria-labelledby="document-checklist-title">
      <h2 id="document-checklist-title">Проверки по каждому документу</h2>
      {error && <RequestError message={error} retry={() => { setError(""); setAttempt((value) => value + 1); }} />}
      {!result && !error && <p className="muted" role="status">Проверяю текст PDF…</p>}
      {result && (
        <>
          {result.documents.map((document, index) => (
            <ChecklistDocument key={document.document_id} document={document} bases={result.bases} expanded={index === 0} />
          ))}
        </>
      )}
    </section>
  );
}

function evidenceKey(item) {
  return JSON.stringify([item.label, item.evidence.map(({ document_id, page, quote }) =>
    JSON.stringify([document_id, page, quote])).sort()]);
}

function ReportLinkRow({ item }) {
  return (
    <details>
      <summary>{linkLabels[item.state]} · {item.label}</summary>
      <div className="package-relationship-content">
        <p>{item.reason}</p>
        <Citations evidence={item.evidence} />
      </div>
    </details>
  );
}

function PackageNextSteps({ links, disabled, onAdd }) {
  const steps = links.filter(({ label }) => label === amendedActLabel)
    .sort((first, second) => nextStepOrder[first.state] - nextStepOrder[second.state]);

  return (
    <section className="surface card package-result" aria-labelledby="package-next-steps-title">
      <h2 id="package-next-steps-title">Что сделать дальше</h2>
      {!steps.length && <p className="muted">В доступном тексте не найдены прямые отсылки к изменяемым актам.</p>}
      {steps.map((item) => {
        const [source] = item.evidence;
        const needsReview = item.state === "needs_review";
        return (
          <article className="package-result" key={source.fragment_id}>
            <div className="actions">
              <h3>{needsReview
                ? <PdfLink href={pdfPage(source)} className="text-link">Сверьте реквизиты на стр. {source.page}</PdfLink>
                : item.reason}</h3>
              {item.state === "mentioned" && (
                <button type="button" className="button secondary" disabled={disabled} onClick={onAdd}>Добавить PDF</button>
              )}
            </div>
            {needsReview && <p>{item.reason}</p>}
            <Citations evidence={item.evidence} showLinks={!needsReview} />
          </article>
        );
      })}
    </section>
  );
}

function DeadlineCheck({ documents, reportVersion }) {
  const [selection, setSelection] = useState({ draft: "", instruction: "" });
  const [confirmed, setConfirmed] = useState(null);
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);

  // Replacement keeps the chosen position in the package while giving the new PDF its own ID.
  const draftId = documents[confirmed?.draft]?.id;
  const instructionId = documents[confirmed?.instruction]?.id;
  const sourceVersion = JSON.stringify([draftId, instructionId, reportVersion]);
  const version = JSON.stringify([sourceVersion, attempt]);
  const current = result?.version === version ? result : null;

  useEffect(() => {
    if (!draftId || !instructionId || !reportVersion) return;
    const controller = new AbortController();
    sendJson("/api/v1/package-check", "POST", {
      draft_id: draftId, instruction_id: instructionId,
    }, controller.signal).then((data) => {
      if (!controller.signal.aborted) setResult({ version, sourceVersion, data });
    }).catch((error) => {
      if (!controller.signal.aborted) setResult({ version, sourceVersion, error: error.message });
    });
    return () => controller.abort();
  }, [draftId, instructionId, reportVersion, sourceVersion, version]);

  const roles = [["draft", "Проект"], ["instruction", "Инструкция"]];
  const evidence = current?.data?.evidence.map((source) => ({
    ...source, title: documents[confirmed[source.role]].title, fragment_id: source.document_id + "-" + source.page,
  }));
  return (
    <section className="surface card package-result" aria-labelledby="package-deadline-title">
      <h2 id="package-deadline-title">Срок ответа на первичное обращение</h2>
      <form className="package-result" onSubmit={(event) => {
        event.preventDefault();
        setConfirmed(selection);
        setAttempt((value) => value + 1);
      }}>
        <div className="package-columns">
          {roles.map(([role, label]) => (
            <label key={role} className="package-field">
              <span className="control-label">{label}</span>
              <select value={selection[role]} onChange={(event) => {
                setSelection({ ...selection, [role]: event.target.value });
                setConfirmed(null);
                setResult(null);
              }}>
                <option value="">Выберите PDF</option>
                {documents.map((file, index) => (
                  <option key={file.id} value={index} disabled={String(index) === selection[role === "draft" ? "instruction" : "draft"]}>
                    {pdfLabel(file.title)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        </div>
        <div className="actions">
          <button type="submit" className="button secondary"
            disabled={!selection.draft || !selection.instruction || !reportVersion || (!!confirmed && !current)}>
            {confirmed ? "Проверить срок повторно" : "Подтвердить пару и проверить срок"}
          </button>
        </div>
      </form>
      {confirmed && !current && (result?.data && result.sourceVersion !== sourceVersion
        ? <p role="status" className="package-stale">Прежний результат устарел. Идёт проверка текущих PDF.</p>
        : <p role="status" className="muted">Проверяю срок по выбранным PDF…</p>)}
      {current?.error && <RequestError message={current.error} retry={() => setAttempt((value) => value + 1)} />}
      {current?.data && (
        <div className="package-result" aria-live="polite">
          <h3 className={"check-status " + ({ match: "pass", mismatch: "mismatch" }[current.data.status] ?? "needs_review")}>
            {deadlineLabels[current.data.status]}
          </h3>
          <p>{current.data.reason}</p>
          {current.data.status !== "match" && <p>{current.data.next_action}</p>}
          {evidence.length > 0 && <Citations evidence={evidence} />}
        </div>
      )}
    </section>
  );
}

function PackageReport({ report, sending }) {
  const withTotal = report.documents.filter((file) => file.total_pages !== null);
  const totalPages = withTotal.reduce((sum, file) => sum + file.total_pages, 0);
  const textPages = withTotal.reduce((sum, file) => sum + file.text_pages, 0);
  const unknownTotals = report.documents.length - withTotal.length;
  const otherLinks = report.links.filter(({ label }) => label !== amendedActLabel);
  const confirmed = otherLinks.filter((link) => link.state === "matched");
  const confirmedCount = report.links.filter((link) => link.state === "matched").length;
  const findings = report.findings.filter((item) => item.state === "mismatch");
  const reviewFindings = report.findings.filter((item) => item.state === "needs_review");
  const findingKeys = new Set(report.findings.map(evidenceKey));
  const openLinks = otherLinks.filter((link) => link.state !== "matched" && !findingKeys.has(evidenceKey(link)));
  const reviewLinks = openLinks.filter((link) => link.state === "needs_review");
  const mentions = openLinks.filter((link) => link.state === "mentioned");
  const model = report.deepseek;

  return (
    <>
      <section className="surface card package-result" aria-labelledby="package-summary-title">
        <h2 id="package-summary-title">Сводка проверки</h2>
        <div>
          <h3>{withTotal.length ? "Распознано " + textPages + " из " + totalPages + " страниц" : "Распознано " + textPages + " страниц"}</h3>
          {unknownTotals > 0 && <p className="muted">У файлов без подсчёта страниц · {unknownTotals}. Покрытие OCR для них неизвестно.</p>}
        </div>
        <div>
          <h3>Что проверили</h3>
          <p>Искали в доступном OCR ссылки на акты и отсылки к приложениям. Подтверждённых связей · {confirmedCount}.</p>
          <p>{report.deadline_comparisons
            ? "Сравнений срока подготовки ответа · " + report.deadline_comparisons + "."
            : "Для сравнения срока подготовки ответа не нашлось сопоставимых пунктов."}</p>
        </div>
        <div className="package-result">
          <h3>Что требует сверки</h3>
          {!reviewLinks.length && !reviewFindings.length && !mentions.length && <p className="muted">Дополнительных вопросов в выполненных проверках не найдено.</p>}
          {reviewLinks.map((item, index) => <ReportLinkRow key={"review-" + index} item={item} />)}
          {reviewFindings.map((item, index) => (
            <details key={"finding-" + index}>
              <summary>Нужна сверка · {item.label}</summary>
              <div className="package-relationship-content">
                <p>{item.source === "deepseek" && <strong>Гипотеза DeepSeek. </strong>}{item.reason}</p>
                <Citations evidence={item.evidence} />
              </div>
            </details>
          ))}
          {mentions.length > 0 && (
            <details>
              <summary>Упоминания без подтверждённой связи · {mentions.length}</summary>
              <div className="package-relationship-content">
                <p className="muted">Проверьте реквизиты, если эти документы должны входить в комплект.</p>
                {mentions.map((item, index) => (
                  <ReportLinkRow key={"mention-" + index} item={item} />
                ))}
              </div>
            </details>
          )}
        </div>
        <div className="package-result">
          <h3>DeepSeek · {sending ? "Выполняется" : modelLabels[model.state]}</h3>
          {model.state === "completed" && model.excerpts_seen != null && (
            <div>
              <p>Выдержек в запросе · {model.excerpts_seen}.</p>
              {!!model.checks?.length && <ul aria-label="Задачи DeepSeek">{model.checks.map((check) => <li key={check}>{check}</li>)}</ul>}
            </div>
          )}
          <p className="muted" role="status">{sending ? "DeepSeek анализирует выдержки…" : model.reason}</p>
        </div>
      </section>
      <section className="surface card package-result" aria-labelledby="package-findings-title">
        <h2 id="package-findings-title">Подтверждённые замечания</h2>
        {!findings.length && <p className="muted">В выполненных проверках подтверждённых замечаний не найдено.</p>}
        {findings.map((item, index) => (
          <article className="package-result" key={item.label + "-" + index}>
            <h3 className="check-status mismatch">{findingLabels[item.state]} · {item.label}</h3>
            <p>{item.reason}</p>
            <Citations evidence={item.evidence} />
          </article>
        ))}
      </section>
      <section className="surface card package-result" aria-labelledby="package-relationships-title">
        <h2 id="package-relationships-title">Подтверждённые связи</h2>
        {!confirmed.length && <p className="muted">{confirmedCount
          ? "Связи с изменяемыми актами показаны в блоке «Что сделать дальше»."
          : "В доступном тексте связи не подтверждены."}</p>}
        {confirmed.map((item, index) => <ReportLinkRow key={"confirmed-" + index} item={item} />)}
      </section>
    </>
  );
}

export function PackageCheck({ library, recognition }) {
  const [files, setFiles] = useState([]);
  const [spellingEnabled, setSpellingEnabled] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadErrors, setUploadErrors] = useState([]);
  const [report, setReport] = useState(null);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [semanticError, setSemanticError] = useState("");
  const [approvedVersion, setApprovedVersion] = useState(null);
  const picker = useRef(null);
  const uploadLock = useRef(false);
  const requestedOCR = useRef(new Set());
  const requestedReport = useRef(null);
  const modelRequest = useRef(null);
  const requestedModelVersion = useRef(null);
  const currentDocuments = new Map(library.data?.map((document) => [document.id, document]));
  const documents = files.map((document) => currentDocuments.get(document.id) ?? document);
  const saved = (library.data ?? []).filter(({ id }) => !files.some((file) => file.id === id));
  const documentIds = JSON.stringify(files.map(({ id }) => id));
  const recognitionStates = documents.map(({ id }) => recognition.forDocument(id));
  const waitingForOCR = documents.some((document, index) => {
    const { pending, queued, active, error } = recognitionStates[index];
    return pending || queued || active || (document.ocr_status === "not_indexed" && !error && !recognition.connectionError);
  });
  const reportKey = JSON.stringify([documentIds, recognition.status?.revision]);
  const currentReport = report?.key === reportKey ? report.data : null;
  const automaticVersion = currentReport?.model_auto_enabled ? currentReport.report_version : null;
  const coverage = new Map(currentReport?.documents.map((item) => [item.document_id, item]));
  const controlsDisabled = checking || uploading || sending;

  useEffect(() => () => {
    modelRequest.current?.abort();
  }, []);

  useEffect(() => {
    if (uploading || !recognition.status) return;
    for (const [index, document] of documents.entries()) {
      const { pending, queued, active, error } = recognitionStates[index];
      if (document.ocr_status === "not_indexed" && !pending && !queued && !active && !error &&
          !requestedOCR.current.has(document.id)) {
        requestedOCR.current.add(document.id);
        recognition.start(document.id);
      }
    }
  }, [documents, recognition, recognitionStates, uploading]);

  useEffect(() => {
    const ids = JSON.parse(documentIds);
    const requestKey = JSON.stringify([reportKey, attempt]);
    if (!ids.length || uploading || waitingForOCR || sending || requestedReport.current === requestKey) return;
    requestedReport.current = requestKey;
    const controller = new AbortController();
    let completed = false;
    setChecking(true);
    setCheckError("");
    sendJson(endpoint, "POST", { document_ids: ids }, controller.signal).then((data) => {
      if (!controller.signal.aborted) {
        setReport((previous) => ({
          key: reportKey,
          data: previous?.data.report_version === data.report_version && previous.data.deepseek.state !== "not_enabled"
            ? previous.data : data,
        }));
      }
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setCheckError(error.message === "Not Found"
          ? "Сервер запущен со старой версией API. Закройте окно запуска и снова откройте start-local.bat."
          : error.message);
      }
    }).finally(() => {
      if (!controller.signal.aborted) {
        completed = true;
        setChecking(false);
      }
    });
    return () => {
      if (!completed) {
        controller.abort();
        if (requestedReport.current === requestKey) requestedReport.current = null;
        setChecking(false);
      }
    };
  }, [attempt, documentIds, reportKey, sending, uploading, waitingForOCR]);

  function changeFiles(nextFiles) {
    setFiles(nextFiles);
    setSemanticError("");
  }

  function addSaved(document) {
    if (document && !files.some(({ id }) => id === document.id)) changeFiles([...files, document]);
  }

  async function addUploads(incoming, replacementId) {
    if (!incoming.length || uploadLock.current || controlsDisabled) return;
    uploadLock.current = true;
    setUploading(true);
    setUploadErrors([]);
    const failures = [];
    const added = [];
    try {
      for (const file of incoming) {
        try {
          added.push(await uploadPdf(file));
        } catch (error) {
          failures.push(file.name + " — " + error.message);
        }
      }
      if (added.length) {
        changeFiles(replacementId
          ? files.map((file) => file.id === replacementId ? added[0] : file)
          : [...files, ...added]);
        library.retry();
      }
      setUploadErrors(failures);
    } finally {
      uploadLock.current = false;
      setUploading(false);
    }
  }

  useEffect(() => {
    if (!automaticVersion || approvedVersion !== automaticVersion || waitingForOCR || checking || uploading || modelRequest.current ||
        requestedModelVersion.current === automaticVersion) return;
    requestedModelVersion.current = automaticVersion;
    const controller = new AbortController();
    modelRequest.current = controller;
    setSending(true);
    setSemanticError("");

    function updateModelReport(data) {
      setReport((previous) => previous?.data.report_version === automaticVersion
        ? { ...previous, data: data ?? {
          ...previous.data,
          deepseek: { state: "unavailable", reason: "Не удалось выполнить смысловой анализ." },
        } } : previous);
    }

    sendJson(endpoint, "POST", {
      document_ids: JSON.parse(documentIds),
      automatic_model: true,
      report_version: automaticVersion,
    }, controller.signal).then((data) => {
      if (!controller.signal.aborted) updateModelReport(data);
    }).catch((error) => {
      if (!controller.signal.aborted) {
        updateModelReport(null);
        setSemanticError(error.message);
      }
    }).finally(() => {
      if (!controller.signal.aborted) {
        modelRequest.current = null;
        setSending(false);
      }
    });
  }, [approvedVersion, automaticVersion, checking, documentIds, uploading, waitingForOCR]);

  const empty = documents.length === 0;
  const visibleReport = !waitingForOCR || sending ? currentReport : null;
  const chooseFiles = () => picker.current?.click();

  return (
    <section className="package-check" aria-labelledby="package-check-title">
      <header className="package-heading">
        <h1 id="package-check-title">Проверить комплект</h1>
        <p className="muted">Загрузите PDF. После распознавания откроются проверки каждого файла и связи между документами.</p>
        <a className="text-link" href="#/library">Открыть библиотеку</a>
      </header>
      <div className="package-options">
        <div className="package-scenarios" role="group" aria-label="Сценарии проверки">
          <button type="button" className="button secondary" aria-pressed={!spellingEnabled}
            onClick={() => setSpellingEnabled(false)}>Комплект</button>
          <button type="button" className="button secondary" aria-pressed={spellingEnabled}
            onClick={() => setSpellingEnabled(true)}>Комплект + орфография</button>
        </div>
        <ul className="package-check-list" aria-label="Проверки">
          <li>Комплектность</li>
          <li>
            <label>
              <input type="checkbox" checked={spellingEnabled} onChange={(event) => setSpellingEnabled(event.target.checked)} />
              Орфография
            </label>
          </li>
        </ul>
      </div>
      <input ref={picker} type="file" accept=".pdf,application/pdf" multiple hidden onChange={(event) => {
        const incoming = [...event.currentTarget.files];
        event.currentTarget.value = "";
        addUploads(incoming);
      }} />
      <div className={empty ? "package-upload package-dropzone" : "package-upload"}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = controlsDisabled ? "none" : "copy";
        }}
        onDrop={(event) => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          if (!controlsDisabled) addUploads([...event.dataTransfer.files]);
        }}>
        <div className="actions">
          <button type="button" className={"button " + (empty ? "primary" : "secondary")} disabled={controlsDisabled}
            onClick={chooseFiles}>
            {empty ? "Загрузить комплект PDF" : "Добавить PDF"}
          </button>
          {empty && <p className="muted">Выберите файлы или перетащите PDF сюда.</p>}
        </div>
        <SavedFiles documents={saved} disabled={controlsDisabled} onAdd={addSaved} />
        {uploading && <p role="status" className="muted">Загружаю PDF…</p>}
        {uploadErrors.length > 0 && <RequestError message={uploadErrors.join(" ")} />}
      </div>
      {library.error && <RequestError message={library.error} retry={library.retry} />}
      {!empty && (
        <>
          {visibleReport && (
            <PackageNextSteps links={visibleReport.links} disabled={controlsDisabled} onAdd={chooseFiles} />
          )}
          <section className="surface card package-result" aria-labelledby="package-files-title">
            <h2 id="package-files-title">Файлы комплекта</h2>
            <ul className="inventory-documents">
              {documents.map((document) => (
                <PackageFile key={document.id} document={document} coverage={coverage.get(document.id)}
                  recognition={recognition} disabled={controlsDisabled} onReplace={addUploads} />
              ))}
            </ul>
            {recognition.connectionError && <p className="muted">{recognition.connectionError}</p>}
          </section>
          {checkError && <RequestError message={checkError} retry={() => setAttempt((value) => value + 1)} />}
          {semanticError && <RequestError message={semanticError} />}
          {!visibleReport && !checkError && (
            <p className="muted" role="status">{waitingForOCR ? "Распознаю PDF комплекта…" : "Собираю локальный отчёт…"}</p>
          )}
          {!uploading && !waitingForOCR && <DocumentChecklist key={reportKey} ids={documentIds} />}
          {automaticVersion && requestedModelVersion.current !== automaticVersion && (
            <section className="surface card package-result" aria-label="Смысловая проверка с DeepSeek">
              <p>DeepSeek получит короткие распознанные выдержки из PDF текущего комплекта.</p>
              <button type="button" className="button secondary" disabled={controlsDisabled || waitingForOCR}
                onClick={() => setApprovedVersion(automaticVersion)}>Подтвердить отправку выдержек</button>
            </section>
          )}
          {visibleReport && (
            <PackageReport report={visibleReport} sending={sending} />
          )}
          <PackageSpelling enabled={spellingEnabled} documentIds={documentIds} documents={documents} />
          {documents.length >= 2 && (
            <div hidden={!visibleReport}>
              <DeadlineCheck documents={documents}
                reportVersion={!uploading && !waitingForOCR ? currentReport?.report_version : null} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
