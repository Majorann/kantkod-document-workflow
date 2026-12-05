import { $, el, button, fileIcon, icon } from "./dokozavr-dom.js";
import { attachmentUrl, downloadChatDraft } from "./dokozavr-api.js";
import { hex } from "./dokozavr-presets.js";
import { renderResult, renderLibraryResult } from "./dokozavr-result.js";
import { resultDraftSources } from "./document-draft-entry.js";

function draftDownload(text) {
  const control = button('', async () => {
    control.disabled = true;
    status.textContent = '';
    try {
      await downloadChatDraft(text);
    } catch {
      status.textContent = 'Не удалось скачать DOCX. Попробуйте ещё раз.';
    } finally {
      control.disabled = false;
    }
  }, 'message-action');
  control.append(icon('scenario-summary'));
  control.title = 'Скачать DOCX';
  control.setAttribute('aria-label', 'Скачать DOCX');
  const copy = button('', async () => {
    status.textContent = '';
    try {
      await navigator.clipboard.writeText(text);
      status.textContent = 'Скопировано';
    } catch {
      status.textContent = 'Не удалось скопировать текст.';
    }
  }, 'message-action');
  copy.append(icon('scenario-clipboard'));
  copy.title = 'Копировать текст';
  copy.setAttribute('aria-label', 'Копировать текст');
  const status = el('span');
  status.setAttribute('role', 'status');
  const row = el('div', undefined, 'message-attachments message-actions');
  row.append(control, copy, status);
  return row;
}

// Optional structured output of the logic check. Only supplied relationships are drawn.
function readLogicMap(raw) {
  if (!Array.isArray(raw?.nodes) || !Array.isArray(raw.edges)) return null;
  const nodes = [], ids = new Set();
  for (const n of raw.nodes) {
    if (typeof n?.id !== 'string' || ids.has(n.id) || typeof n.title !== 'string' || !n.title.trim()) continue;
    ids.add(n.id);
    nodes.push({id:n.id, title:n.title, text:typeof n.text === 'string' ? n.text : ''});
  }
  if (!nodes.length) return null;
  const edges = raw.edges.filter(e => ids.has(e?.from) && ids.has(e?.to))
    .map(e => ({from:e.from, to:e.to, label:typeof e.label === 'string' ? e.label : ''}));
  return {nodes, edges};
}
function logicMapView(data) {
  const box = el('section', undefined, 'logic-map');
  const top = el('div', undefined, 'map-head');
  const scale = el('select');
  scale.setAttribute('aria-label','Масштаб Logic Map');
  for (const percent of [50,75,100,125,150,200]) scale.add(new Option(percent+'%',String(percent),false,percent===100));
  top.append(el('strong','Logic Map'),scale);
  const viewport = el('div',undefined,'map-scroll'), track = el('div',undefined,'map-track');
  viewport.tabIndex=0;
  viewport.setAttribute('aria-label','Горизонтальная карта логических связей');
  const detail = el('div',undefined,'map-info');
  detail.setAttribute('aria-live','polite');
  const byId = new Map(data.nodes.map(n => [n.id,n]));
  function inspect(n, control) {
    for (const item of track.children) item.setAttribute('aria-pressed',String(item===control));
    detail.replaceChildren(el('strong',n.title),el('p',n.text));
    for (const e of data.edges.filter(e => e.from===n.id || e.to===n.id)) {
      detail.append(el('p',byId.get(e.from).title+' → '+byId.get(e.to).title+(e.label?' · '+e.label:'')));
    }
  }
  for (const n of data.nodes) {
    const b = button(n.title,()=>inspect(n,b),'map-node');
    track.append(b);
  }
  scale.onchange=()=>{track.style.zoom=Number(scale.value)/100};
  viewport.append(track);
  box.append(top,viewport,detail);
  track.firstChild.click();
  return box;
}

function renderMarkdown(text, registerMarkdown, sourceUrls) {
  const body = el('div', text, 'dokozavr-markdown');
  import('./dokozavr-markdown.jsx').then(({ mountMarkdown }) => {
    if (!body.isConnected) return;
    const log = $('log');
    const atEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
    registerMarkdown(mountMarkdown(body, text, sourceUrls));
    if (atEnd) log.scrollTop = log.scrollHeight;
  }).catch(() => { body.style.whiteSpace = 'pre-wrap'; });
  return body;
}

export function createMessageView({ canUseModel, sendExcerpt, attachSearchResult, openDocumentDraft }) {
  return function renderMessage(m, registerMarkdown) {
      const markdown = (text, sources) => renderMarkdown(text, registerMarkdown, sources?.map(({ original_url }) => original_url));
      const node = el('div', undefined, 'bubble' + (m.role === 'assistant' ? ' reply' : ''));
      if (m.title) {
        node.style.setProperty('--accent', hex(m.color) ? m.color : '#bcb9c9');
      }
      if (m.role === 'user' && m.scenarioTag) {
        node.append(el('span', '$' + m.scenarioTag, 'message-scenario-tag'));
      }
      if (Array.isArray(m.sections) && m.sections.length) {
        for (const section of m.sections) {
          const heading = el('strong', section.name);
          heading.style.color = hex(section.color) ? section.color : '#bcb9c9';
          node.append(heading, el('p', section.text));
        }
      } else if ((!m.request && m.result) || (m.generalChat && m.role === 'assistant')) {
        node.append(markdown(m.text));
      } else if (m.pendingCheck) {
        const status = el('span', m.text);
        status.setAttribute('role', 'status');
        node.append(status);
      } else if (!m.result) {
        node.append(document.createTextNode(m.text));
      }
      if (m.attachments?.length) {
        const files = el('div', undefined, 'message-attachments');
        for (const file of m.attachments) {
          const url = attachmentUrl(file);
          const item = el(url ? 'a' : 'span', undefined, 'message-file');
          item.title = file.title;
          if (url) {
            item.href = url;
            item.target = '_blank'; item.rel = 'noopener';
          }
          item.append(fileIcon(file.format), el('span', file.title)); files.append(item);
        }
        node.append(files);
      }
      const map = readLogicMap(m.logicMap);
      if (map) node.append(logicMapView(map));
      if (m.result) {
        if (m.documentNames && m.request?.scenario_id === 'full_ai') {
          node.append(el('strong', m.documentNames[m.request.document_ids[0]]));
        }
        node.append(renderResult(m.result, m.request, m.runState, canUseModel() ? sendExcerpt : null, markdown,
          m.documentNames, m.messageId));
      }
      if (m.libraryResult) node.append(renderLibraryResult(m.libraryResult, attachSearchResult));
      const draftSources = resultDraftSources(m.result, m.libraryResult);
      if (draftSources.length) {
        const draft = button('Создать документ по источникам', () => openDocumentDraft(draftSources, draft), 'action');
        draft.setAttribute('aria-haspopup', 'dialog');
        node.append(draft);
      }
      const exportText = m.draftText || (m.downloadableDraft && m.text);
      if (m.role === 'assistant' && exportText?.trim()) node.append(draftDownload(exportText));
      return node;
  };
}
