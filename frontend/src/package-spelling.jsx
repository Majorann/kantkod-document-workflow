import React, { useEffect, useState } from "react";
import { PdfLink, RequestError, sendJson } from "./ui.jsx";

const pageNotes = {
  ocr_only: "Не проверено: доступен только распознанный текст",
  scan: "Не проверено: скан без надёжного текстового слоя",
  no_text: "Не проверено: нет подходящего русского текста",
  unreadable: "Не удалось прочитать пригодный текстовый слой",
};

function SpellingFile({ file, indexedPages }) {
  const skipped = new Map();
  for (const { page, state } of file.skipped_pages) {
    const note = (state === "scan" || state === "no_text") && indexedPages?.includes(page) ? "ocr_only" : state;
    const pages = skipped.get(note) ?? [];
    pages.push(page);
    skipped.set(note, pages);
  }
  return (
    <article className="package-result">
      <h3>{file.filename}</h3>
      {file.error ? <p>{file.error}</p> : (
        <p>Проверено страниц: {file.checked_pages} из {file.total_pages}.</p>
      )}
      {[...skipped].map(([reason, pages]) => (
        <details key={reason}>
          <summary>{pageNotes[reason]} · {pages.length}</summary>
          <div className="actions package-skipped-pages">
            {pages.map((page) => (
              <PdfLink key={page} href={file.pdf_url + "#page=" + page} className="text-link">Стр. {page}</PdfLink>
            ))}
          </div>
        </details>
      ))}
      {file.findings.map(({ original, suggestion, quote, page, pdf_url }) => (
        <div className="source package-evidence" key={page + "-" + original}>
          <p>«{original}» → «{suggestion}»</p>
          <blockquote>{quote}</blockquote>
          <PdfLink href={pdf_url} className="text-link">Открыть стр. {page}</PdfLink>
        </div>
      ))}
    </article>
  );
}

function SpellingResult({ documentIds, documents }) {
  const [result, setResult] = useState(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    sendJson("/api/v1/package-spelling", "POST", { document_ids: JSON.parse(documentIds) }, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) setResult({ error: error.message });
      });
    return () => controller.abort();
  }, [documentIds, attempt]);

  function retry() {
    setResult(null);
    setAttempt((value) => value + 1);
  }

  if (!result) return <p role="status" className="muted">Проверяю орфографию по текстовому слою PDF…</p>;
  if (result.error) {
    return <RequestError message={"Не удалось проверить орфографию. " + result.error} retry={retry} />;
  }
  const { state, documents: files, error } = result.data;
  const count = files.reduce((total, file) => total + file.findings.length, 0);
  const indexedPages = new Map(documents.map((file) => [file.id, file.indexed_pages]));
  return (
    <>
      {state === "unavailable" ? (
        error
          ? <RequestError message={"Не удалось проверить орфографию. " + error} retry={retry} />
          : <p role="status">Не удалось проверить орфографию. Ни одна страница не подошла для проверки.</p>
      ) : (
        <p role="status">
          {state === "partial" && "Проверена часть страниц. "}
          {count ? "Возможные опечатки · " + count + ". Сверьте варианты с оригиналом."
            : "В проверенном тексте возможных опечаток не найдено."}
        </p>
      )}
      {files.map((file) => <SpellingFile key={file.document_id} file={file} indexedPages={indexedPages.get(file.document_id)} />)}
    </>
  );
}

export function PackageSpelling({ enabled, documentIds, documents }) {
  return (
    <section className="surface card package-result" aria-labelledby="package-spelling-title">
      <h2 id="package-spelling-title">Орфография</h2>
      {enabled
        ? <SpellingResult key={documentIds} documentIds={documentIds} documents={documents} />
        : <p className="muted">Не запускалась.</p>}
    </section>
  );
}
