import { freshDocuments } from "./dokozavr-api.js";
import { confirmAssistedSearch } from "./scenario-web-search.js";

function selectExcerpts(sources) {
  const byDocument = new Map();
  const candidates = sources.filter(({ id, quote }) => /^[a-f0-9]{64}$/.test(id) && quote && quote.length <= 1200);
  for (const source of candidates) {
    if (!byDocument.has(source.document_id)) byDocument.set(source.document_id, source);
  }
  const selected = new Set();
  let length = 0;
  for (const source of [...byDocument.values(), ...candidates]) {
    if (selected.has(source)) continue;
    const size = JSON.stringify({ text: source.quote, formula_result: null }).length + 8;
    if (length + size > 12000) continue;
    selected.add(source);
    length += size;
    if (selected.size === 8) break;
  }
  return [...selected];
}

export async function librarySourcesRequest(result, question) {
  const ids = [...new Set(result.evidence.map(({ document_id }) => document_id))].slice(0, 8);
  if (!ids.length) return null;
  const documents = (await freshDocuments(ids)).filter(({ version }) => version);
  if (!documents.length) return null;
  return {
    scenario_id: "search",
    query: question,
    document_ids: documents.map(({ id }) => id),
    versions: Object.fromEntries(documents.map(({ id, version }) => [id, version])),
  };
}

export async function approveSearchModel(request, sources, initialText = "") {
  const excerpts = selectExcerpts(sources);
  const allowPublic = !request?.mention_ids?.length && request?.scenario_id !== "summary";
  if (!excerpts.length && (!allowPublic || !initialText)) return null;
  const publicQuery = await confirmAssistedSearch({
    initialText: excerpts.length ? "" : initialText, question: request?.query, excerpts, allowPublic,
  });
  if (publicQuery === null) return null;
  if (!excerpts.length) return {
    scenario_id: "consultation",
    public_query: publicQuery,
    document_ids: [],
    permissions: { allow_model: true, allow_web: true },
  };
  return {
    ...request,
    ...(publicQuery && { scenario_id: "consultation", public_query: publicQuery }),
    permissions: { allow_model: true, excerpt_ids: excerpts.map(({ id }) => id),
      ...(publicQuery && { allow_web: true }) },
  };
}

export function searchModelIssue(result) {
  if (result.web_status === "cited" || result.findings?.some(({ code }) => ["ai_search", "ai_summary"].includes(code))) return "";
  if (result.ai?.some(({ state }) => state === "completed") && result.findings?.some(({ status }) => status === "confirmed")) return "";
  if (result.web_status === "no_sources") return "ИИ Ассистент не вернул проверяемых ссылок.";
  if (result.web_status === "unavailable") return "Веб-поиск ИИ Ассистента недоступен.";
  const missingPublicQuery = result.limitations?.find(({ code }) => code === "model_public_source_needed");
  if (missingPublicQuery) return missingPublicQuery.message;
  return result.ai?.find(({ reason }) => reason)?.reason || "ИИ Ассистент не сформировал ответ. Локальный результат доступен.";
}
