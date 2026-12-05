import { locationLabel } from "./scenario-fields.js";
import { pdfReviewSource } from "./dokozavr-pdf-review.js";
import { decisionSelect, openPackageReview, packageReviewDecision, reviewTargets } from "./dokozavr-package-review.js";

const findingStates = {
  confirmed: "Подтверждено",
  potential: "Потенциальное несоответствие",
  not_found: "Не найдено",
  needs_review: "Требуется ручная сверка",
  not_checked: "Не проверено",
  unavailable: "Операция недоступна",
};
const findingCodes = {
  confirmed_missing_appendix: "Подтверждено отсутствие приложения",
  package_document_not_attached: "Документ не приложен",
};
const analysisStates = { completed: "Завершён", failed: "Прерван", cancelled: "Отменён" };
const operationStates = { partial: "Проверка выполнена частично", unavailable: "Проверка недоступна" };
const summaryTopics = {
  purpose: "Назначение", provisions: "Ключевые положения", obligations: "Обязательства",
  deadlines: "Сроки", responsible: "Ответственные", decisions: "Решения",
};
const aiStates = {
  partial: "ИИ Ассистент обработал часть данных",
  failed: "Не удалось получить пригодный ответ ИИ Ассистента",
  declined: "Данные не отправлены в ИИ Ассистент",
  unavailable: "ИИ Ассистент недоступен",
};
const urgent = new Set(["needs_review", "not_checked", "unavailable"]);
let nextQuoteId = 0;

function element(tag, text, cls) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}

function sourceLink(value, title, web = false) {
  try {
    const url = new URL(value, location.origin);
    if (web ? !["http:", "https:"].includes(url.protocol) || url.username || url.password
      : url.origin !== location.origin || !url.pathname.startsWith("/api/v1/")) return element("span", title);
    const anchor = element("a", title);
    anchor.href = url.href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
  } catch {
    return element("span", title);
  }
}

function openSource(source, compact = false) {
  const address = source.legacy ? "PDF · стр. " + source.page : locationLabel(source);
  const label = compact ? address.replace(/^PDF · /, "") : address;
  const link = sourceLink(source.original_url || source.pdf_url, source.title + " · " + label);
  const page = source.legacy ? source.page : source.location?.kind === "pdf" ? source.location.page : null;
  pdfReviewSource(link, page, source.quote, source.title);
  return link;
}

function sourceCard(source, approve, compact) {
  const item = element("li");
  const link = openSource(source, compact);
  if (compact) {
    link.className = "source-pill";
    if (source.quote) {
      const quote = element("span", source.quote, "source-preview");
      quote.id = "source-quote-" + ++nextQuoteId;
      quote.setAttribute("role", "tooltip");
      link.setAttribute("aria-describedby", quote.id);
      if (link.tagName !== "A") link.tabIndex = 0;
      item.append(quote);
    }
  }
  item.append(link);
  if (!compact && source.quote) item.append(element("blockquote", source.quote));
  if (approve && source.quote?.length <= 1200 && /^[a-f0-9]{64}$/.test(source.id)) {
    const button = element("button", "Отправить выдержку в ИИ Ассистент");
    button.type = "button";
    button.onclick = () => approve([source]);
    item.append(button);
  }
  return item;
}

function listOfSources(sources, approve, compact = true) {
  const list = element("ul", "", compact ? "source-pills" : "");
  list.append(...sources.map((source) => sourceCard(source, approve, compact)));
  return list;
}

function table(headers) {
  const wrapper = element("div", "", "dokozavr-result-table");
  const grid = element("table");
  const head = grid.createTHead().insertRow();
  for (const title of headers) {
    const heading = element("th", title);
    heading.scope = "col";
    head.append(heading);
  }
  wrapper.append(grid);
  return [wrapper, grid.createTBody()];
}

function findingLabel(row) {
  return findingCodes[row.code] || findingStates[row.status] || row.status;
}

function packageDecision(decision, title) {
  const label = element("label", "", "package-decision");
  label.append(element("span", "Решение сотрудника"));
  const select = decisionSelect(title);
  const status = element("small");
  status.setAttribute("role", "status");
  const sync = () => { select.value = decision.value.status; };
  sync();
  decision.events.addEventListener("change", sync);
  select.onchange = () => {
    status.textContent = decision.save({ status: select.value });
    sync();
  };
  label.append(select, status);
  return label;
}

function packageTable(rows, approve, queue) {
  const [wrapper, body] = table(["Что проверили", "Результат", "Что делать"]);
  wrapper.classList.add("package-table");
  const grid = body.parentElement;
  grid.setAttribute("role", "table");
  grid.tHead.setAttribute("role", "rowgroup");
  grid.tHead.rows[0].setAttribute("role", "row");
  for (const cell of grid.tHead.rows[0].cells) cell.setAttribute("role", "columnheader");
  body.setAttribute("role", "rowgroup");
  for (const review of rows) {
    const { row, sources, targets, decision } = review;
    const entry = body.insertRow();
    entry.setAttribute("role", "row");
    const item = entry.insertCell();
    item.append(element("span", row.title));
    if (sources.length) {
      const evidence = element("details", "", "package-evidence");
      evidence.append(element("summary", "Источники · " + sources.length), listOfSources(sources, null, false));
      item.append(evidence);
    }
    entry.insertCell().append(element("span", findingLabel(row), "finding-status"));
    const action = row.code === "confirmed_missing_appendix" ? "Приложите отсутствующий документ."
      : row.status === "confirmed" ? ""
      : row.status === "not_found" ? "Проверьте, нужно ли добавить документ."
      : "Сверьте с оригиналами.";
    const next = entry.insertCell();
    if (row.detail && row.detail !== row.title) next.append(element("p", row.detail));
    if (action) next.append(element("p", action));
    if (approve && row.status === "needs_review" && sources.length === 2
        && sources.every(({ id, quote }) => /^[a-f0-9]{64}$/.test(id) && quote?.length <= 1200)) {
      const button = element("button", "Сверить выдержки с ИИ Ассистентом");
      button.type = "button";
      button.onclick = () => approve(sources);
      next.append(button);
    }
    if (targets.length || queue.includes(review)) {
      const compare = element("button", "Сверить страницы", "package-compare-button");
      compare.type = "button";
      compare.setAttribute("aria-haspopup", "dialog");
      compare.onclick = () => openPackageReview(compare, review, queue);
      next.append(compare);
    }
    if (queue.includes(review)) {
      next.append(packageDecision(decision, row.title));
    }
    if (!next.childNodes.length) next.textContent = "—";
    for (const cell of entry.cells) cell.setAttribute("role", "cell");
  }
  return wrapper;
}

function packageReport(findings, references, approve, messageId) {
  const sections = { confirmed: 2, not_found: 3, not_checked: 4, unavailable: 4 };
  const groups = [
    { title: "Нужно добавить", rows: [] },
    { title: "Нужно сверить", rows: [] },
    { title: "Подтверждённые связи", rows: [], collapsed: true },
    { title: "Справочные отсылки", rows: [], collapsed: true },
    { title: "Не проверено", rows: [], collapsed: true },
  ];
  findings.forEach((row, index) => {
    if (row.operation !== "package") return;
    const missing = ["confirmed_missing_appendix", "package_document_not_attached"].includes(row.code);
    const group = missing ? 0 : (sections[row.status] ?? 1);
    const sources = references(row);
    groups[group].rows.push({ row, sources, targets: reviewTargets(sources), decision: packageReviewDecision(messageId, index) });
  });
  const queue = groups[1].rows;
  const report = element("div", "", "package-report");
  for (const { title, rows, collapsed } of groups) {
    if (!rows.length) continue;
    const group = element(collapsed ? "details" : "section");
    group.append(element(collapsed ? "summary" : "h3", title + " · " + rows.length));
    if (rows === queue) {
      const start = element("button", "Начать сверку замечаний", "package-compare-button");
      start.type = "button";
      start.setAttribute("aria-haspopup", "dialog");
      start.onclick = () => {
        const first = queue.find(item => item.decision.value.status === "pending") || queue[0];
        openPackageReview(start, first, queue);
      };
      group.append(start);
    }
    group.append(packageTable(rows, approve, queue));
    report.append(group);
  }
  return report;
}

function quoteDifference(text, other, style) {
  const paragraph = element("p");
  if (!other || text === other) {
    paragraph.textContent = text;
    return paragraph;
  }
  const words = text.match(/\s+|[^\s]+/gu) || [];
  const comparison = other.match(/\s+|[^\s]+/gu) || [];
  let start = 0;
  while (start < words.length && start < comparison.length && words[start] === comparison[start]) start++;
  let end = words.length, otherEnd = comparison.length;
  while (end > start && otherEnd > start && words[end - 1] === comparison[otherEnd - 1]) { end--; otherEnd--; }
  paragraph.append(document.createTextNode(words.slice(0, start).join("")));
  if (end > start) paragraph.append(element("mark", words.slice(start, end).join(""), style));
  paragraph.append(document.createTextNode(words.slice(end).join("")));
  return paragraph;
}

function deadlineTable(result, confirmed) {
  const headings = confirmed ? ["Было", "Стало", "В инструкции"] : ["Старая редакция", "Новая редакция", "Инструкция"];
  const groups = result.document_ids.map((id, index) => ({
    index, heading: headings[index], sources: result.sources.filter(({ document_id }) => document_id === id),
  }));
  const columns = confirmed ? groups : groups.filter(({ sources }) => sources.length);
  const [wrapper, body] = table(columns.map(({ heading }) => heading));
  const entry = body.insertRow();
  for (const { index, sources } of columns) {
    const cell = entry.insertCell();
    if (sources.length) {
      for (const source of sources) {
        if (source.quote) {
          const peer = groups[1 - index]?.sources;
          const other = confirmed && index < 2 && sources.length === 1 && peer?.length === 1 ? peer[0].quote : null;
          cell.append(quoteDifference(source.quote, other, index === 0 ? "diff-before" : "diff-after"));
        }
        cell.append(listOfSources([source]));
      }
    }
    else cell.textContent = "Цитата для сверки недоступна.";
  }
  return wrapper;
}

function summaryContent(rows, sourcesFor, markdown) {
  const content = element("div", "", "summary-content");
  const deadlines = new Map();
  const references = [];
  const excerpts = [];
  for (const row of rows) {
    const sources = sourcesFor(row);
    if (row.code === "ai_task_table" || row.code === "local_task_table") {
      if (row.code === "ai_task_table") content.append(element("p", findingLabel(row) + " · " + row.title, "finding-status"));
      content.append(markdown(row.detail, sources));
      continue;
    }

    const source = sources[0];
    const deadline = row.code === "local_document_deadline";
    const reference = row.code === "local_document_reference";
    const excerpt = row.status === "confirmed" && row.title === "Выдержка из документа";
    let title = row.title;
    if (deadline && source && title.startsWith(source.title + " · ")) title = title.slice(source.title.length + 3);
    if (excerpt) title = summaryTopics[row.topic] || source?.title || title;
    if (reference) title = source?.title || title;
    const entry = element("div", "", "summary-entry");
    entry.append(element("h3", deadline || reference || excerpt ? title : findingLabel(row) + " · " + title,
      urgent.has(row.status) || row.status === "potential" ? "finding-status" : ""));
    const detail = row.detail || (reference ? source?.quote : "");
    if (detail && detail !== row.title) entry.append(element("p", detail));
    if (sources.length) entry.append(listOfSources(sources, null, true));

    if (deadline && source) {
      const key = source.document_id;
      if (!deadlines.has(key)) {
        const group = element("section", "", "summary-document");
        group.append(element("h2", source.title));
        deadlines.set(key, group);
      }
      deadlines.get(key).append(entry);
    } else if (reference) references.push(entry);
    else if (excerpt) excerpts.push(entry);
    else content.append(entry);
  }
  content.append(...deadlines.values());
  for (const [title, entries] of [["Выдержки из документов", excerpts], ["Связанные документы", references]]) {
    if (!entries.length) continue;
    if (content.childElementCount) {
      const details = element("details", "", "summary-details");
      details.append(element("summary", title), ...entries);
      content.append(details);
    } else {
      content.append(element("h2", title), ...entries);
    }
  }
  return content;
}

export function renderResult(result, request, runState, sendExcerpt, markdown, scopeNames = {}, messageId) {
  const area = element("section", "", "dokozavr-sources");
  const { findings = [], sources = [], operations = [], ai = [], coverage = [], errors = [], limitations = [] } = result;
  const scenario = result.scenario_id ?? request?.scenario_id;
  const singleOperation = operations.length === 1 ? operations[0].operation : null;
  const isSearch = (scenario ?? singleOperation) === "search" || (scenario === "consultation" && request?.permissions?.allow_model);
  const isSummary = scenario === "summary" || singleOperation === "summary";
  const compact = isSearch || isSummary;
  const byId = new Map(sources.map((source) => [source.id, source]));
  const references = (row) => row.source_ids.map((id) => byId.get(id)).filter(Boolean);
  const name = (id) => scopeNames[id] || sources.find(({ document_id }) => document_id === id)?.title || id;
  const approve = sendExcerpt && request && !request.permissions?.allow_model && !request.permissions?.allow_web
    && operations.some(({ operation }) => ["search", "summary", "consultation", "package"].includes(operation))
    ? (items) => sendExcerpt(items, request) : null;

  if (runState && runState !== "completed") {
    area.append(element("p", "Анализ · " + (analysisStates[runState] || runState), "analysis-state"));
  }
  for (const entry of ai) {
    const label = aiStates[entry.state];
    if (label) area.append(element("p", [label, entry.reason].filter(Boolean).join(" · "), "result-status"));
  }
  const immediate = new Set([
    ...errors.map(({ message }) => message),
    ...limitations.filter(({ code }) => code.startsWith("model_") || code === "excerpts_not_approved").map(({ message }) => message),
  ]);
  if (result.web_status === "unavailable") immediate.add("Веб-поиск недоступен. Интернет-источники не проверены.");
  if (result.web_status === "no_sources") immediate.add("ИИ Ассистент не вернул пригодных ссылок для ответа.");
  if (result.web_status === "not_used" && request?.permissions?.allow_web) immediate.add("ИИ Ассистент не использовал веб-поиск.");
  for (const message of immediate) area.append(element("p", message, "result-status"));

  const isImpact = result.scenario_id === "change_impact";
  const packageRows = findings.filter(({ operation }) => operation === "package");
  for (const operation of operations) {
    if (operationStates[operation.state]) area.append(element("p", operationStates[operation.state], "result-status"));
    if (!(isImpact && findings.length) && !(operation.operation === "consultation" && result.web_status === "cited")
        && !(operation.operation === "full_ai" && operation.summary?.startsWith("ИИ-проверка: полностью обработано"))) {
      area.append(element("p", operation.summary));
    }
  }
  if (packageRows.length) area.append(packageReport(findings, references, approve, messageId));
  if (isImpact) {
    const finding = findings[0];
    if (finding) {
      const title = finding.status === "needs_review" ? finding.title : findingLabel(finding) + " · " + finding.title;
      area.append(element("p", title, "finding-status"));
      if (finding.detail) area.append(element("p", finding.detail));
    }
    if (sources.length) area.append(deadlineTable(result, finding?.status === "confirmed"));
  }

  const rows = findings.filter(({ operation }) => !["package", "change_impact"].includes(operation));
  const rendered = new Set();
  if (isSummary) {
    const content = summaryContent(rows.filter((row) => row.detail || urgent.has(row.status)
      || row.status === "potential" || row.status === "confirmed"), (row) => {
      const items = references(row);
      items.forEach((source) => rendered.add(source.id));
      return items;
    }, markdown);
    if (content.childElementCount) area.append(content);
  } else {
    for (const row of rows) {
      const items = references(row);
      if (row.code === "verified_reply_deadline") {
        items.forEach((source) => rendered.add(source.id));
        if (items.length) area.append(listOfSources(items, null, isSearch));
        continue;
      }
      if (isSearch && row.status === "not_found" && items.length) {
        const [best, ...matches] = items;
        const more = element("details");
        area.append(listOfSources([best], approve, false));
        if (matches.length) {
          more.append(element("summary", "Другие совпадения · " + matches.length), listOfSources(matches, approve));
          area.append(more);
        }
        items.forEach((source) => rendered.add(source.id));
        continue;
      } else if (row.code === "ai_search") {
        area.append(element("p", row.detail));
      } else if (["ai_task_table", "local_task_table"].includes(row.code)) {
        area.append(markdown(row.detail, items));
      } else if (row.detail || urgent.has(row.status) || row.status === "potential" || row.status === "confirmed") {
        const title = row.operation === "full_ai" && row.title === "Замечание ИИ" ? "Замечание" : row.title;
        area.append(element("p", findingLabel(row) + " · " + title, "finding-status"));
        if (row.detail && row.detail !== row.title) area.append(element("p", row.detail));
      } else continue;
      items.forEach((source) => rendered.add(source.id));
      if (items.length) area.append(listOfSources(items, approve, true));
    }
  }
  if (!operations.length && request && (result.markdown || result.summary) && result.web_status !== "cited") {
    area.append(markdown(result.markdown || result.summary));
  }
  if (result.web_status === "cited") {
    const webHeading = "### По интернет-источникам";
    const offset = result.markdown.indexOf(webHeading);
    area.append(markdown(offset >= 0 ? result.markdown.slice(offset) : result.markdown));
    const links = element("ul");
    for (const source of result.web_sources) {
      const row = element("li");
      row.append(sourceLink(source.url, source.title, true));
      links.append(row);
    }
    area.append(links);
  }

  if (!isImpact && !packageRows.length) {
    const remaining = sources.filter(({ id }) => !rendered.has(id));
    const visible = isSummary ? 0 : 3;
    if (remaining.length && visible) area.append(listOfSources(remaining.slice(0, visible), approve, true));
    if (remaining.length > visible) {
      const more = element("details");
      more.append(element("summary", "Другие источники · " + (remaining.length - visible)),
        listOfSources(remaining.slice(visible), isSummary ? null : approve, true));
      area.append(more);
    }
  }
  if (approve && operations.some(({ operation }) => operation === "summary")) {
    const items = sources.filter(({ quote }) => quote.length <= 1200);
    if (items.length) {
      const send = element("button", request.query?.startsWith("Таблица поручений") ? "Заполнить таблицу с ИИ Ассистентом" : "Собрать сводку с ИИ Ассистентом");
      send.type = "button";
      send.onclick = () => approve(items.slice(0, 8));
      area.append(send);
      if (isSummary) {
        const individual = items.filter(({ id }) => /^[a-f0-9]{64}$/.test(id));
        if (individual.length) {
          const details = element("details", "", "summary-details");
          details.append(element("summary", "Отправить отдельную выдержку в ИИ Ассистент"),
            listOfSources(individual, approve, true));
          area.append(details);
        }
      }
    }
  }

  const details = element("details", "", compact ? "result-coverage compact-coverage" : "result-coverage");
  details.append(element("summary", compact ? "Охват" : "Охват и ограничения"));
  const skipped = new Set();
  for (const operation of coverage) {
    if (operation.blocks_total != null) {
      details.append(element("p", "Блоков обработано: " + operation.blocks_processed + " из " + operation.blocks_total));
      if (operation.cross_groups_total) details.append(element("p", "Межблочных групп сверено: " + operation.cross_groups_processed + " из " + operation.cross_groups_total));
      for (const block of operation.skipped_blocks || []) details.append(element("p", "Блок " + block.index + " · " + block.reason));
    }
    for (const doc of operation.documents) {
      const title = name(doc.document_id);
      const pages = doc.total_pages != null
        ? compact ? (doc.text_pages ?? 0) + "/" + doc.total_pages + " стр. с текстом"
          : "страниц с текстом " + (doc.text_pages ?? 0) + " из " + doc.total_pages
        : "";
      const processed = doc.fully_processed_pages != null ? "полностью обработано " + doc.fully_processed_pages : "";
      if (compact) {
        const row = element("p", "", "coverage-document");
        row.append(element("span", title));
        if (pages || processed) row.append(element("span", [pages, processed].filter(Boolean).join(" · "), "coverage-count"));
        details.append(row);
      } else {
        details.append(element("p", [title, pages, processed].filter(Boolean).join(" · ")));
      }
      if (doc.reason) {
        details.append(element("p", doc.reason));
        if (doc.state === "skipped" || doc.state === "partial") skipped.add(title + " · " + doc.reason);
      }
      for (const page of doc.skipped_pages || []) details.append(element("p", "Стр. " + page.page + " · " + page.reason));
    }
  }
  for (const reason of skipped) area.append(element("p", reason, "result-status"));
  for (const issue of limitations) if (!immediate.has(issue.message)) details.append(element("p", issue.message));
  if (details.childNodes.length > 1) area.append(details);
  return area;
}

export function renderLibraryResult(result, onAttach) {
  const area = element("section", "", "dokozavr-sources");
  if (result.answer) area.append(element("p", result.answer));
  if (result.evidence.length) {
    area.append(listOfSources(result.evidence.map((entry) => ({ ...entry, legacy: true })), null, true));
  }
  for (const card of result.documents.slice(0, 20)) {
    const entry = element("p");
    const pdf = "/api/v1/library/" + encodeURIComponent(card.id) + "/pdf";
    const attach = element("button", "Прикрепить для уточнения");
    attach.type = "button";
    attach.onclick = () => onAttach(card, result.query);
    const review = sourceLink(pdf, "Просмотреть страницы");
    pdfReviewSource(review, 1, "", card.title);
    entry.append(sourceLink(pdf, card.title), " ", review, " ", attach);
    area.append(entry);
  }
  if (result.documents.length > 20) area.append(element("p", "Уточните запрос, чтобы увидеть остальные документы."));
  return area;
}
