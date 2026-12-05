import { icon } from "./dokozavr-dom.js";
import "./dokozavr-pdf-review.css";

const zoomLevels = [100, 125, 150, 175, 200, 250, 300];
const states = {
  located: "Строки цитаты выделены на странице.",
  located_anchor: "Выделено начало фрагмента из разметки. Цитата может быть сокращена.",
  ambiguous: "Цитата повторяется на странице. Сверьте её вручную.",
  unmatched: "Точное место цитаты не найдено. Сверьте текст на странице.",
  no_text: "Текст страницы не распознан. Проверьте ориентацию и повторите OCR.",
  ocr_unavailable: "Локальное распознавание недоступно. Страницу можно сверить вручную.",
};
const rotations = [
  [0, "Как в оригинале"], [90, "На 90° вправо"], [270, "На 90° влево"],
  [180, "На 180°"], [2, "На 2° вправо"], [-2, "На 2° влево"],
];
const scopes = {
  act: "В заголовке есть ссылка на постановление",
  order: "В заголовке есть ссылка на порядок",
};

function node(tag, value = "", className = "") {
  const element = document.createElement(tag);
  element.textContent = value;
  element.className = className;
  return element;
}

function iconButton(key, label, type = "button") {
  const button = node("button", "", "pdf-review-icon");
  button.type = type;
  button.title = label;
  button.setAttribute("aria-label", label);
  button.append(icon(key));
  return button;
}

export function createPageViewer(preview) {
  let zoomIndex = 0;
  const toolbar = node("div", "", "pdf-review-zoom");
  toolbar.setAttribute("role", "group");
  toolbar.setAttribute("aria-label", "Масштаб страницы");
  const less = iconButton("minus", "Уменьшить");
  const more = iconButton("plus", "Приблизить");
  const reset = node("button", "", "pdf-review-zoom-level");
  reset.type = "button";
  reset.title = "Сбросить масштаб";
  reset.setAttribute("aria-label", "Сбросить масштаб");
  const value = node("span");
  value.setAttribute("aria-live", "polite");
  reset.append(value);
  toolbar.append(less, reset, more);

  function refreshControls() {
    const hasPage = Boolean(preview.querySelector("img")?.naturalWidth);
    less.disabled = !hasPage || zoomIndex === 0;
    more.disabled = !hasPage || zoomIndex === zoomLevels.length - 1;
    reset.disabled = !hasPage;
    const percent = zoomLevels[zoomIndex] + "%";
    if (value.textContent !== percent) value.textContent = percent;
  }

  function setZoom(index) {
    const sheet = preview.firstElementChild;
    if (!sheet || index === zoomIndex || index < 0 || index >= zoomLevels.length) return;
    const before = sheet.getBoundingClientRect();
    if (!before.width || !before.height) return;
    const frame = preview.getBoundingClientRect();
    const cx = frame.left + preview.clientWidth / 2;
    const cy = frame.top + preview.clientHeight / 2;
    zoomIndex = index;
    preview.style.setProperty("--review-scale", zoomLevels[index] / 100);
    const after = sheet.getBoundingClientRect();
    preview.scrollLeft += after.left + (cx - before.left) * after.width / before.width - cx;
    preview.scrollTop += after.top + (cy - before.top) * after.height / before.height - cy;
    refreshControls();
  }

  less.onclick = () => setZoom(zoomIndex - 1);
  more.onclick = () => setZoom(zoomIndex + 1);
  reset.onclick = () => setZoom(0);
  refreshControls();
  return { toolbar, refreshControls };
}

export function pdfReviewTarget(url, page, quote, title) {
  if (!url || !Number.isInteger(page) || page < 1) return null;
  let original;
  try {
    original = new URL(url, location.origin);
  } catch {
    return null;
  }
  const route = original.pathname.match(/^\/api\/v1\/(?:library\/([\w-]+)\/pdf|scenarios\/documents\/([\w-]+)\/original)$/);
  if (!route || original.origin !== location.origin) return null;
  const api = "/api/v1/scenarios/documents/" + (route[1] || route[2]) + "/pdf-review" + original.search;
  original.hash = "page=" + page;
  return { api, original, page, quote: quote || "", title };
}

export async function fetchReviewPage(target, signal, rotation = 0, retry = false) {
  const response = await fetch(target.api, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page: target.page, quote: target.quote, rotation, retry }),
    signal,
  });
  if (!response.ok) {
    const error = new Error(response.status === 409
      ? "Версия PDF изменилась. Выполните исходную проверку заново."
      : "Не удалось показать страницу. Повторите попытку или откройте исходный PDF.");
    error.status = response.status;
    throw error;
  }
  return response.json();
}

export function reviewPageStatus(data, quote) {
  return quote || data.state === "no_text" || data.state === "ocr_unavailable"
    ? states[data.state] : "Страница открыта для сверки.";
}

export function showReviewPage(preview, viewer, data, page, signal) {
  const sheet = node("div", "", "pdf-review-sheet");
  const image = node("img");
  image.alt = "Страница " + page + " PDF";
  sheet.append(image);
  for (const [left, top, right, bottom] of data.bounds) {
    const highlight = node("span", "", "pdf-review-highlight");
    highlight.setAttribute("aria-hidden", "true");
    Object.assign(highlight.style, {
      left: left * 100 + "%", top: top * 100 + "%",
      width: (right - left) * 100 + "%", height: (bottom - top) * 100 + "%",
    });
    sheet.append(highlight);
  }
  preview.replaceChildren(sheet);
  viewer.refreshControls();
  function align() {
    if (signal.aborted) return;
    const [left, top, right] = data.bounds[0] ?? [0, 0, 0];
    const sheetRect = sheet.getBoundingClientRect();
    const previewRect = preview.getBoundingClientRect();
    preview.scrollLeft += sheetRect.left - previewRect.left + ((left + right) * image.width - preview.clientWidth) / 2;
    preview.scrollTop += sheetRect.top - previewRect.top + top * image.height - 64;
    viewer.refreshControls();
  }
  image.addEventListener("load", align, { once: true });
  image.src = "data:image/png;base64," + data.png;
  return () => { if (image.naturalWidth) align(); };
}

export function pdfReviewSource(link, page, quote, documentTitle) {
  const target = link.tagName === "A" && pdfReviewTarget(link.href, page, quote, documentTitle);
  if (!target) return;
  link.setAttribute("aria-haspopup", "dialog");
  link.addEventListener("click", (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    openReview(link, target.api, target.original, page, target.quote, documentTitle);
  });
}

function openReview(trigger, api, original, sourcePage, quote, documentTitle) {
  let page = sourcePage;
  let latest;
  const quotes = new Map([[sourcePage, quote]]);
  const dialog = node("dialog", "", "pdf-review");
  dialog.setAttribute("aria-labelledby", "pdf-review-title");
  const header = node("header", "", "pdf-review-header");
  const title = node("h2", "Сверка с оригиналом");
  title.id = "pdf-review-title";
  const identity = node("div", "", "pdf-review-identity");
  identity.append(title);
  if (documentTitle) {
    const name = node("p", documentTitle);
    name.title = documentTitle;
    identity.append(name);
  }
  const close = iconButton("close", "Закрыть");
  close.autofocus = true;
  close.onclick = () => dialog.close();
  header.append(identity, close);

  const layout = node("div", "", "pdf-review-layout");
  const preview = node("div", "", "pdf-review-preview");
  preview.setAttribute("aria-label", "Изображение страницы");
  preview.setAttribute("role", "region");
  preview.tabIndex = 0;
  const viewer = createPageViewer(preview);
  const canvas = node("div", "", "pdf-review-canvas");
  canvas.append(viewer.toolbar, preview);
  const sidebar = node("section", "", "pdf-review-sidebar");
  const pageLink = node("a", "Открыть исходный PDF ↗");
  pageLink.target = "_blank";
  pageLink.rel = "noopener noreferrer";
  const status = node("p", "", "pdf-review-status");
  status.setAttribute("role", "status");
  const citation = node("section", "", "pdf-review-detail");
  const citationText = node("blockquote");
  citation.append(node("h3", "Цитата"), citationText);
  const structure = node("section", "", "pdf-review-detail");
  const recovered = node("details", "", "pdf-review-detail");
  recovered.hidden = true;

  const pager = node("form", "", "pdf-review-pager");
  const pageField = node("input");
  pageField.type = "number";
  pageField.min = "1";
  pageField.required = true;
  pageField.id = "pdf-review-page";
  const pageLabel = node("label", "Страница PDF");
  pageLabel.htmlFor = pageField.id;
  const total = node("span");
  const go = iconButton("arrowRight", "Перейти", "submit");
  pager.append(pageLabel, pageField, total, go);

  const tools = node("form", "", "pdf-review-tools");
  const rotation = node("select");
  rotation.id = "pdf-review-rotation";
  for (const [value, label] of rotations) {
    const option = node("option", label);
    option.value = value;
    rotation.append(option);
  }
  const rotationLabel = node("label", "Повернуть страницу");
  rotationLabel.htmlFor = rotation.id;
  const run = node("button", "Повторить OCR");
  const toolHint = node("small", "Текст повторного OCR доступен в этом окне для ручной сверки.");
  tools.append(rotationLabel, rotation, run, toolHint);
  sidebar.append(pager, pageLink, status, citation, structure, tools, recovered);
  layout.append(canvas, sidebar);
  dialog.append(header, layout);
  document.body.append(dialog);
  dialog.addEventListener("close", () => {
    latest?.abort();
    dialog.remove();
    if (trigger.isConnected) trigger.focus();
  }, { once: true });
  dialog.showModal();

  async function load(angle, retry = false) {
    latest?.abort();
    const controller = new AbortController();
    latest = controller;
    const target = page;
    original.hash = "page=" + target;
    pageLink.href = original.href;
    pageField.value = target;
    const currentQuote = quotes.get(target) || "";
    citation.hidden = !currentQuote;
    citationText.textContent = currentQuote;
    status.textContent = retry ? "Повторно распознаём страницу…" : "Открываем страницу…";
    preview.setAttribute("aria-busy", "true");
    run.disabled = true;
    if (!retry) {
      preview.replaceChildren();
      viewer.refreshControls();
    }
    structure.replaceChildren();
    recovered.hidden = true;
    try {
      const data = await fetchReviewPage({ api, page: target, quote: currentQuote }, controller.signal, angle, retry);
      if (controller.signal.aborted) return;
      pageField.max = data.total_pages;
      total.textContent = "из " + data.total_pages;
      showReviewPage(preview, viewer, data, target, controller.signal);
      const state = reviewPageStatus(data, currentQuote);
      status.textContent = (data.recovered_text ? "OCR выполнен для выбранной ориентации. " : "") + state;
      if (data.heading) {
        const label = data.heading_source === "packet" ? "Заголовок в разметке"
          : data.heading_source === "docling" ? "Возможный заголовок · Docling" : "Возможный заголовок приложения";
        structure.append(node("h3", label), node("p", data.heading));
        if (scopes[data.heading_scope]) structure.append(node("small", scopes[data.heading_scope]));
      }
      if (data.parent) {
        const parent = node("button", "Родительский раздел · стр. " + data.parent.page, "pdf-review-parent");
        parent.type = "button";
        parent.onclick = () => {
          page = data.parent.page;
          if (!quotes.has(page)) quotes.set(page, data.parent.quote);
          rotation.value = "0";
          pageField.focus();
          load(0);
        };
        structure.append(parent);
      }
      if (data.recovered_text) {
        recovered.replaceChildren(node("summary", "Текст повторного OCR"), node("pre", data.recovered_text));
        recovered.open = !currentQuote || data.state !== "located";
        recovered.hidden = false;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        status.textContent = error.status ? error.message : "Не удалось показать страницу. Повторите попытку или откройте исходный PDF.";
        if (error.status === 409) {
          preview.replaceChildren();
          viewer.refreshControls();
        }
      }
    } finally {
      if (!controller.signal.aborted) {
        run.disabled = false;
        preview.removeAttribute("aria-busy");
      }
    }
  }
  pager.onsubmit = (event) => {
    event.preventDefault();
    page = pageField.valueAsNumber;
    rotation.value = "0";
    load(0);
  };
  tools.onsubmit = (event) => {
    event.preventDefault();
    load(Number(rotation.value), true);
  };
  load(0);
}
