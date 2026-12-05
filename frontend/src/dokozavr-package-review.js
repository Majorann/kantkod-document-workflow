import { button, el, icon } from "./dokozavr-dom.js";
import {
  createPageViewer, fetchReviewPage, pdfReviewTarget, reviewPageStatus, showReviewPage,
} from "./dokozavr-pdf-review.js";
import "./dokozavr-package-review.css";

const choices = {
  pending: "Ожидает сверки",
  confirmed: "Подтверждено",
  dismissed: "Замечание снято",
};

export function packageReviewDecision(messageId, index) {
  const key = messageId && `dokozavr.package-review.v1.${messageId}.${index}`;
  const events = new EventTarget();
  let value = { status: "pending", note: "" };
  try {
    const saved = key && localStorage.getItem(key);
    if (Object.hasOwn(choices, saved)) value.status = saved;
    else if (saved) {
      const parsed = JSON.parse(saved);
      if (parsed && Object.hasOwn(choices, parsed.status) && typeof parsed.note === "string") value = parsed;
    }
  } catch {
    // The row is still available for review when storage cannot be read.
  }
  return {
    get value() { return value; },
    events,
    save(update) {
      const next = { ...value, ...update };
      try {
        if (key) localStorage.setItem(key, JSON.stringify(next));
      } catch {
        return "Не удалось сохранить решение.";
      }
      value = next;
      events.dispatchEvent(new Event("change"));
      return key ? "Сохранено в этом браузере." : "Решение записано для открытого отчёта.";
    },
  };
}

export function decisionSelect(title) {
  const select = el("select");
  select.setAttribute("aria-label", "Решение сотрудника · " + title);
  for (const [value, label] of Object.entries(choices)) select.append(new Option(label, value));
  return select;
}

export function reviewTargets(sources) {
  return sources.filter(source => source.location?.kind === "pdf").map(source =>
    pdfReviewTarget(source.original_url || source.pdf_url, source.location.page, source.quote, source.title)
  ).filter(Boolean);
}

function movedTarget(target, page, quote = "") {
  return pdfReviewTarget(target.original.href, page, quote, target.title);
}

function pane(label, manual = false) {
  let active;
  let original;
  let align;
  let current;
  let chosen;
  let reviewed;
  const section = el("section", "", "package-review-pane");
  section.setAttribute("aria-label", label);
  const heading = el("h3", label);
  const sourceTitle = el("p", "", "package-review-document");
  const external = el("a", "Открыть PDF ↗");
  external.target = "_blank";
  external.rel = "noopener noreferrer";
  const sourceSelect = el("select");
  sourceSelect.setAttribute("aria-label", "Источник для сопоставления");
  const pageInput = el("input");
  pageInput.type = "number";
  pageInput.min = "1";
  pageInput.required = true;
  pageInput.setAttribute("aria-label", "Страница для сопоставления");
  const jump = el("form", "", "package-review-jump");
  jump.append(pageInput, el("button", "Открыть страницу"));
  const context = el("div", "", "package-review-context");
  const controls = el("div", "", "package-review-pane-controls");
  controls.append(sourceTitle, external);
  const preview = el("div", "", "pdf-review-preview");
  preview.setAttribute("role", "region");
  preview.setAttribute("aria-label", "PDF · " + label);
  preview.tabIndex = 0;
  const viewer = createPageViewer(preview);
  const status = el("p", "", "package-review-status");
  status.setAttribute("role", "status");
  const quote = el("details", "", "package-review-quote");
  const quoteText = el("blockquote");
  quote.append(el("summary", "Цитата"), quoteText);
  if (manual) controls.append(sourceSelect, jump);
  section.append(heading, controls, context, viewer.toolbar, preview, status, quote);

  function cancel() {
    active?.abort();
    align = null;
  }

  async function load(target) {
    cancel();
    current = target;
    const controller = new AbortController();
    active = controller;
    preview.replaceChildren();
    viewer.refreshControls();
    context.replaceChildren();
    sourceTitle.textContent = target ? `${target.title} · стр. ${target.page}` : "";
    sourceTitle.title = sourceTitle.textContent;
    external.hidden = !target;
    quote.hidden = !target?.quote;
    quote.open = false;
    quoteText.textContent = target?.quote || "";
    if (!target) {
      status.textContent = manual ? "В отчёте нет второй страницы. Укажите её, если найдёте вручную."
        : "В отчёте нет страницы-источника для этого замечания.";
      return;
    }
    external.href = target.original.href;
    status.textContent = "Открываем страницу…";
    try {
      const data = await fetchReviewPage(target, controller.signal);
      if (controller.signal.aborted) return;
      align = showReviewPage(preview, viewer, data, target.page, controller.signal);
      if (target === chosen) reviewed = target;
      if (manual) pageInput.max = data.total_pages;
      status.textContent = reviewPageStatus(data, target.quote);
      if (data.parent) {
        context.append(button("Родительский раздел · стр. " + data.parent.page,
          () => load(movedTarget(target, data.parent.page, data.parent.quote))));
      }
      if (original && original.page !== target.page) {
        context.append(button("Вернуться к источнику", () => load(original)));
      }
    } catch (error) {
      if (!controller.signal.aborted) status.textContent = error.status ? error.message : "Не удалось открыть страницу.";
    }
  }

  function setSources(sources, fallback, savedPage) {
    const selected = sources.find(item => item.api === savedPage?.api && item.page === savedPage?.page);
    const manualBase = [fallback, ...sources].find(item => item?.api === savedPage?.api);
    const initial = selected || (manualBase && Number.isInteger(savedPage?.page) && savedPage.page > 0
      ? movedTarget(manualBase, savedPage.page) : sources[0]);
    original = sources[0] || null;
    sourceSelect.replaceChildren(...sources.map((item, index) =>
      new Option(`${item.title} · стр. ${item.page}`, index)));
    const manualOption = new Option("Страница выбрана вручную", "");
    manualOption.disabled = true;
    sourceSelect.append(manualOption);
    sourceSelect.hidden = sources.length < 2;
    chosen = initial;
    reviewed = null;
    const initialIndex = sources.indexOf(initial);
    sourceSelect.value = initialIndex >= 0 ? initialIndex : "";
    jump.hidden = !fallback && !initial;
    pageInput.removeAttribute("max");
    pageInput.value = initial?.page ?? "";
    sourceSelect.onchange = () => {
      original = sources[Number(sourceSelect.value)];
      pageInput.removeAttribute("max");
      pageInput.value = original.page;
      chosen = original;
      reviewed = null;
      load(chosen);
    };
    jump.onsubmit = event => {
      event.preventDefault();
      const base = current || fallback;
      if (!base) return;
      chosen = original?.api === base.api && original.page === pageInput.valueAsNumber
        ? original : movedTarget(base, pageInput.valueAsNumber);
      if (chosen !== original) sourceSelect.value = "";
      reviewed = null;
      load(chosen);
    };
    load(initial);
  }

  return { section, setSources, cancel, align: () => align?.(), get target() { return reviewed; } };
}

export function openPackageReview(trigger, first, queue) {
  let entry;
  let mobileSide = 0;
  const drafts = new Map();
  const dialog = el("dialog", "", "pdf-review package-review");
  dialog.setAttribute("aria-labelledby", "package-review-title");
  const heading = el("h2", "Сверка страниц");
  heading.id = "package-review-title";
  const rowTitle = el("p");
  const identity = el("div", "", "pdf-review-identity");
  identity.append(heading, rowTitle);
  const close = button("", () => dialog.close(), "pdf-review-icon");
  close.setAttribute("aria-label", "Закрыть");
  close.title = "Закрыть";
  close.autofocus = true;
  close.append(icon("close"));
  const header = el("header", "", "pdf-review-header");
  header.append(identity, close);

  const details = el("p", "", "package-review-reason");
  const comparison = el("div", "", "package-review-pages");
  const left = pane("Источник из отчёта");
  const right = pane("Страница для сопоставления", true);
  comparison.append(left.section, right.section);
  const tabs = el("div", "", "package-review-switch");
  tabs.setAttribute("role", "group");
  tabs.setAttribute("aria-label", "Открытая страница на узком экране");
  for (const [index, title] of ["Источник", "Сопоставление"].entries()) {
    tabs.append(button(title, () => {
      mobileSide = index;
      switchSide();
    }));
  }
  function switchSide() {
    comparison.dataset.active = String(mobileSide);
    Array.from(tabs.children).forEach((tab, index) => tab.setAttribute("aria-pressed", index === mobileSide));
    if (mobileSide === 0) left.align();
    else right.align();
  }

  const footer = el("footer", "", "package-review-footer");
  const decisions = el("form", "", "package-review-decision");
  const position = el("span", "", "package-review-position");
  position.setAttribute("role", "status");
  const navigation = el("div", "", "package-review-navigation");
  const previous = button("Предыдущее", () => navigate(-1));
  const next = button("Следующее замечание", () => navigate(1));
  navigation.append(position, previous, next);
  footer.append(decisions, navigation);
  dialog.append(header, details, tabs, comparison, footer);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    left.cancel();
    right.cancel();
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
  }, { once: true });

  function pendingNeighbor(direction) {
    const index = queue.indexOf(entry);
    return (direction > 0 ? queue.slice(index + 1) : queue.slice(0, Math.max(0, index)).reverse())
      .find(item => item.decision.value.status === "pending");
  }

  function refreshNavigation() {
    const index = queue.indexOf(entry);
    const remaining = queue.filter(item => item.decision.value.status === "pending").length;
    position.textContent = queue.length ? `${index >= 0 ? `${index + 1} из ${queue.length} · ` : ""}Ожидают сверки: ${remaining}` : "";
    previous.disabled = !pendingNeighbor(-1);
    next.disabled = !pendingNeighbor(1);
    navigation.hidden = !queue.length;
  }

  function navigate(direction) {
    const neighbor = pendingNeighbor(direction);
    if (!neighbor) return;
    show(neighbor);
    heading.focus();
  }

  function show(item) {
    entry = item;
    rowTitle.textContent = item.row.title;
    rowTitle.title = item.row.title;
    details.textContent = item.row.detail || "";
    details.hidden = !item.row.detail;
    left.setSources(item.targets.slice(0, 1));
    right.setSources(item.targets.slice(1), item.targets[0], item.decision.value.page);
    mobileSide = 0;
    switchSide();
    decisions.replaceChildren();
    decisions.hidden = !queue.includes(item);
    if (!decisions.hidden) {
      const select = decisionSelect(item.row.title);
      const note = el("input");
      note.type = "text";
      note.maxLength = 500;
      note.placeholder = "Причина или примечание";
      note.setAttribute("aria-label", "Причина или примечание");
      const saved = drafts.get(item) || item.decision.value;
      select.value = saved.status;
      note.value = saved.note;
      const storeDraft = () => drafts.set(item, { status: select.value, note: note.value });
      select.onchange = storeDraft;
      note.oninput = storeDraft;
      const status = el("small");
      status.setAttribute("role", "status");
      decisions.append(select, note, el("button", "Сохранить решение"), status);
      decisions.onsubmit = event => {
        event.preventDefault();
        const target = right.target;
        status.textContent = item.decision.save({
          status: select.value, note: note.value.trim(),
          page: target ? { api: target.api, page: target.page } : item.decision.value.page,
        });
        refreshNavigation();
      };
    }
    refreshNavigation();
  }

  heading.tabIndex = -1;
  dialog.showModal();
  show(first);
}
