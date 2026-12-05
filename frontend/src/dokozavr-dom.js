import { scenarioIconPaths } from "./scenario-icons.js";

export const $=id=>document.getElementById(id);
export function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node}
export function button(label,fn,cls){const b=el('button',label,cls);b.type='button';b.onclick=fn;return b}
const paths={pin:'M9 3h6 M10 3v6l-3 3v2h10v-2l-3-3V3 M12 14v7',trash:'M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5',library:'M3 4h3v16H3z M9 4h3v16H9z m6-15 3-1 4 15-3 1z',search:'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',pen:'M13 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6 M10 15l1-4L19 3l3 3-8 8z',panel:'M3 5h18v14H3z M9 5v14',all:'m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',spell:'m3 16 5-12 5 12 M5 12h6 M14 16l3 3 5-7',logic:'M5 4h5v5H5z M14 15h6v5h-6z M7 9v8h7',links:'m10 14 4-4 M8 16l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0 M13 16a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1',shield:'m12 3 8 3v6c0 4-5 8-8 9-3-1-8-5-8-9V6z M8 12l3 3 5-6',law:'m3 8 9-5 9 5z M5 11v7 M10 11v7 M15 11v7 M20 11v7 M3 21h18',custom:'m12 3 8 5v9l-8 5-8-5V8z M4 8l8 5 8-5 M12 13v9',import:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',export:'M12 16V4m-5 5 5-5 5 5 M4 16v4h16v-4',plus:'M12 5v14 M5 12h14',history:'M4 10a8 8 0 1 1 1 7 M3 5v5h5 M12 7v5l4 2',close:'m6 6 12 12 M18 6 6 18',arrowRight:'M5 12h14m-6-6 6 6-6 6',minus:'M5 12h14',clip:'m8 14 7-7a2 2 0 0 1 3 3l-8 8a4 4 0 0 1-6-6l9-9a5 5 0 0 1 7 7l-9 9',up:'M12 19V5m-6 6 6-6 6 6'};
export function icon(key){const ns='http://www.w3.org/2000/svg',s=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('class','glyph');s.setAttribute('aria-hidden','true');for(const [k,v] of Object.entries({d:paths[key]||scenarioIconPaths[key?.slice(9)]||paths.custom,fill:'none',stroke:'currentColor','stroke-width':1.5,'stroke-linecap':'round','stroke-linejoin':'round'}))p.setAttribute(k,v);s.append(p);return s}


export const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const fileLabels = {
  pdf: 'PDF', docx: 'W', doc: 'W', xlsx: 'X', xls: 'X', txt: 'TXT',
  md: 'MD', markdown: 'MD', png: 'PNG', jpg: 'JPG', jpeg: 'JPG',
};

export function fileIcon(format) {
  const type = String(format || '').toLowerCase();
  const badge = el('span', fileLabels[type] || 'FILE', 'file-type-icon');
  badge.dataset.format = type;
  badge.setAttribute('aria-hidden', 'true');
  return badge;
}
