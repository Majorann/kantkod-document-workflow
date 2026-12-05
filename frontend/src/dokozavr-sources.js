import { el, button } from "./dokozavr-dom.js";

export function renderResultDetails(result, request, sendExcerpt) {
  const details = el('details', undefined, 'dokozavr-sources');
  const sources = [...(result.sources || []), ...(result.web_sources || [])];
  const issues = [...(result.errors || []), ...(result.limitations || [])];
  if (!sources.length && !issues.length) return details;
  details.append(el('summary', 'Источники и ограничения' + (sources.length ? ' · ' + sources.length : '')));
  const list = el('ul');
  for (const source of sources) {
    const item = el('li');
    const title = (source.title || 'Источник') + (source.location?.page ? ' · стр. ' + source.location.page : '');
    const url = source.original_url || source.pdf_url || source.url;
    const link = safeSource(url, Boolean(source.url));
    if (link) {
      link.textContent = title;
      item.append(link);
    } else item.append(el('span', title));
    if (source.quote) item.append(el('blockquote', source.quote));
    if (source.quote && request && /^[a-f0-9]{64}$/.test(source.id) && !request.permissions?.allow_model
      && !request.permissions?.allow_web && ['search', 'summary', 'consultation'].includes(request.scenario_id)) {
      item.append(button('Отправить выдержку в DeepSeek', () => sendExcerpt(source, request)));
    }
    list.append(item);
  }
  for (const issue of issues) if (issue.message) list.append(el('li', issue.message));
  details.append(list);
  return details;
}

function safeSource(value, web) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value, location.origin);
    if (web ? !['https:', 'http:'].includes(url.protocol) : url.origin !== location.origin || !url.pathname.startsWith('/api/v1/')) return null;
    const link = el('a');
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  } catch { return null; }
}
