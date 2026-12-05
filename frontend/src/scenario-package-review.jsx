import React, { useState } from "react";
import { sendJson } from "./ui.jsx";

const endpoint = "/api/v1/package-report";

function evidenceKey(evidence) {
  return JSON.stringify(evidence.map(({ document_id, page, quote }) =>
    JSON.stringify([document_id, page, quote])).sort());
}

function rowKey(row) {
  return JSON.stringify([row.label, row.state, row.reason, evidenceKey(row.evidence)]);
}

export function PackagePairReview({ documentIds, busy }) {
  const [report, setReport] = useState(null);
  const [selected, setSelected] = useState(null);
  const [response, setResponse] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function load() {
    setPending(true);
    setError("");
    setResponse(null);
    try {
      const current = await sendJson(endpoint, "POST", { document_ids: documentIds });
      const open = new Set([...current.links, ...current.findings]
        .filter(({ state }) => state === "needs_review" || state === "mismatch")
        .map(({ evidence }) => evidenceKey(evidence)));
      const pairs = current.review_pairs.filter(({ excerpts }) => open.has(evidenceKey(excerpts.map(({ evidence }) => evidence))));
      setReport({ ...current, pairs });
      setSelected(pairs[0] ?? null);
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  async function send() {
    setPending(true);
    setError("");
    setResponse(null);
    try {
      const next = await sendJson(endpoint, "POST", {
        document_ids: documentIds,
        consent: {
          report_version: report.report_version,
          excerpt_ids: selected.excerpts.map(({ excerpt_id }) => excerpt_id),
        },
      });
      const previous = new Set([...report.links, ...report.findings].map(rowKey));
      const additions = [...next.links, ...next.findings].filter((row) =>
        row.state === "needs_review" && !previous.has(rowKey(row)));
      setResponse({ ...next.deepseek, additions });
    } catch (failure) {
      setError(failure.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="scenario-pair-review">
      {!report && <button type="button" disabled={busy || pending} onClick={load}>
        Проверить пару выдержек с ИИ Ассистентом
      </button>}
      {report && !selected && <p>Для спорных связей в этом комплекте нет проверяемой пары выдержек.</p>}
      {selected && <>
        <label>Спорная связь
          <select value={selected.excerpts[0].excerpt_id + selected.excerpts[1].excerpt_id}
            disabled={busy || pending} onChange={(event) => {
              setSelected(report.pairs.find(({ excerpts }) => excerpts[0].excerpt_id + excerpts[1].excerpt_id === event.target.value));
              setResponse(null);
              setError("");
            }}>
            {report.pairs.map(({ label, excerpts }) => {
              const id = excerpts[0].excerpt_id + excerpts[1].excerpt_id;
              return <option key={id} value={id}>{label} · стр. {excerpts.map(({ evidence }) => evidence.page).join(" и ")}</option>;
            })}
          </select>
        </label>
        <p>ИИ Ассистент получит только эти две выдержки с ID файлов и номерами страниц.</p>
        {selected.excerpts.map(({ excerpt_id, evidence }) => <blockquote key={excerpt_id}>
          <strong>{evidence.title} · стр. {evidence.page}</strong>
          <p>{evidence.quote}</p>
        </blockquote>)}
        <button type="button" disabled={busy || pending} onClick={send}>Подтвердить и отправить пару</button>
      </>}
      {pending && <p role="status">{selected ? "ИИ Ассистент сверяет выдержки…" : "Подбираю спорные пары…"}</p>}
      {error && <p role="alert">{error}</p>}
      {response && <div role="status">
        <strong>Нужна сверка</strong>
        <p>{response.reason}</p>
        {response.additions.map((row) => <p key={rowKey(row)}>{row.label}. {row.reason}</p>)}
      </div>}
      {response?.state === "unavailable" && <button type="button" disabled={busy || pending} onClick={load}>
        Обновить выдержки
      </button>}
    </div>
  );
}
