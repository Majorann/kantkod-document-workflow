import {
  freshDocuments, getDocument, loadCatalog, loadLibrary, queueRecognition,
  runScenario, sendChat, upload, waitForRecognition,
} from "./dokozavr-api.js";

'use strict';
const $=id=>document.getElementById(id);
function el(tag,text,cls){const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(cls)node.className=cls;return node}
function button(label,fn,cls){const b=el('button',label,cls);b.type='button';b.onclick=fn;return b}
const paths={library:'M3 4h3v16H3z M9 4h3v16H9z m6-15 3-1 4 15-3 1z',search:'M16 16l5 5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',pen:'M13 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6 M10 15l1-4L19 3l3 3-8 8z',panel:'M3 5h18v14H3z M9 5v14',all:'m12 3 9 5-9 5-9-5z M3 12l9 5 9-5 M3 16l9 5 9-5',spell:'m3 16 5-12 5 12 M5 12h6 M14 16l3 3 5-7',logic:'M5 4h5v5H5z M14 15h6v5h-6z M7 9v8h7',links:'m10 14 4-4 M8 16l-1 1a3.5 3.5 0 0 1-5-5l4-4a3.5 3.5 0 0 1 5 0 M13 16a3.5 3.5 0 0 0 5 0l4-4a3.5 3.5 0 0 0-5-5l-1 1',shield:'m12 3 8 3v6c0 4-5 8-8 9-3-1-8-5-8-9V6z M8 12l3 3 5-6',law:'m3 8 9-5 9 5z M5 11v7 M10 11v7 M15 11v7 M20 11v7 M3 21h18',custom:'m12 3 8 5v9l-8 5-8-5V8z M4 8l8 5 8-5 M12 13v9',import:'M12 3v12m-5-5 5 5 5-5 M4 16v4h16v-4',export:'M12 16V4m-5 5 5-5 5 5 M4 16v4h16v-4',plus:'M12 5v14 M5 12h14',history:'M4 10a8 8 0 1 1 1 7 M3 5v5h5 M12 7v5l4 2',close:'m6 6 12 12 M18 6 6 18',clip:'m8 14 7-7a2 2 0 0 1 3 3l-8 8a4 4 0 0 1-6-6l9-9a5 5 0 0 1 7 7l-9 9',up:'M12 19V5m-6 6 6-6 6 6'};
function icon(key){const ns='http://www.w3.org/2000/svg',s=document.createElementNS(ns,'svg'),p=document.createElementNS(ns,'path');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('class','glyph');s.setAttribute('aria-hidden','true');for(const [k,v] of Object.entries({d:paths[key]||paths.custom,fill:'none',stroke:'currentColor','stroke-width':1.5,'stroke-linecap':'round','stroke-linejoin':'round'}))p.setAttribute(k,v);s.append(p);return s}
const stamp=()=>new Date().toISOString(),uid=()=>crypto.randomUUID();
const baseline=[
['all','Проверить всё','#A4A7B2','Собери результаты пяти стандартных проверок по категориям.','Единый отчёт с отдельным разделом каждой проверки.'],
['spell','Орфография и пунктуация','#8295AC','Проверь орфографию, пунктуацию, грамматику, опечатки, повторы слов, согласование и речевые конструкции.','Для каждого замечания укажи цитату, исправление и объяснение.'],
['logic','Логика и структура','#968BAA','Проверь последовательность изложения, связность, противоречия, повторы положений, структуру, неоднозначности и соответствие выводов содержанию.','Список замечаний с цитатой, обоснованием и предложением.'],
['links','Реквизиты и ссылки','#7E9E9B','Проверь номера, даты, наименования организаций, реквизиты актов, ссылки на статьи, части и пункты. Проверь внутренние ссылки и пропуски. При отсутствии источника укажи, что достоверность реквизита не подтверждена.','Таблица реквизитов с источником и статусом подтверждения.'],
['shield','Антикоррупционная проверка','#AD987D','Выяви неопределённые формулировки, чрезмерную свободу усмотрения, необоснованные исключения, непрозрачные процедуры, избыточные требования и возможности злоупотребления полномочиями.','Предварительный аналитический вывод с цитатами и ограничениями.'],
['law','Конституционная проверка','#A38691','Проверь возможные противоречия конституционным принципам, правам и свободам человека в заданной юрисдикции по указанным источникам. Если юрисдикция или источники не заданы, запроси уточнение.','Предварительный аналитический вывод с источниками, цитатами и ограничениями.']
].map(([id,name,color,prompt,outputFormat])=>({id,name,color,prompt,outputFormat,icon:id,description:'',isBuiltIn:true,createdAt:stamp(),updatedAt:stamp(),jurisdiction:'',sources:''}));
const fields=Object.keys(baseline[0]),modelKey='dinocube.scenarios.v1';
const hex=v=>/^#[0-9a-f]{6}$/i.test(v);
const defaults=id=>baseline.find(s=>s.id===id);
function validate(data){
 if(data?.schemaVersion!==1||!Array.isArray(data.scenarios)||!data.scenarios.length||data.scenarios.length>1000)throw Error('Проверьте версию формата и список сценариев.');
 const seen=new Set();
 return data.scenarios.map(s=>{
 if(!s||typeof s!=='object'||fields.filter(k=>!['isBuiltIn','jurisdiction','sources'].includes(k)).some(k=>typeof s[k]!=='string')||!s.name.trim()||!s.prompt.trim()||!s.id.trim()||!hex(s.color)||typeof s.isBuiltIn!=='boolean'||[s.createdAt,s.updatedAt].some(v=>!Number.isFinite(Date.parse(v)))||['jurisdiction','sources'].some(k=>s[k]!=null&&typeof s[k]!=='string'))throw Error('Некорректные поля сценария. Проверьте название, инструкцию, цвет и даты.');
 if(seen.has(s.id))throw Error('В файле повторяется идентификатор сценария.');seen.add(s.id);
 return Object.fromEntries(fields.map(k=>[k,s[k]??'']));
 });
}
function packet(list){return {schemaVersion:1,scenarios:list.map(s=>Object.fromEntries(fields.map(k=>[k,s[k]])))}}
let scenarios=baseline.map(s=>({...s})),startupIssue='';
try{const raw=localStorage.getItem(modelKey);if(raw){const saved=validate(JSON.parse(raw));scenarios=[...baseline.map(b=>({...saved.find(s=>s.id===b.id)||b,isBuiltIn:true})),...saved.filter(s=>!defaults(s.id)).map(s=>({...s,isBuiltIn:false}))]}}catch{startupIssue='Не удалось прочитать сохранённые сценарии.'}
function commit(next){try{localStorage.setItem(modelKey,JSON.stringify(packet(next)));scenarios=next;if(library.open)renderLibrary();renderRail();renderChips();return true}catch{notice('Не удалось сохранить сценарии в хранилище браузера.');return false}}
function copyOf(s){return {...s,id:uid(),name:s.name+' (копия)',isBuiltIn:false,createdAt:stamp(),updatedAt:stamp()}}
function download(list){const url=URL.createObjectURL(new Blob([JSON.stringify(packet(list),null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='докозавр-сценарии.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}


let selected=null, documents=[], mentionIds=[], impact={}, loading=false, busy=false, closeTimer,toastTimer, menuId=null;
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function notice(message){const target=$('sheet').open?$('sheetNotice'):library.open?$('libraryNotice'):$('toast');target.textContent=message;clearTimeout(toastTimer);toastTimer=setTimeout(()=>target.textContent='',5500)}
document.querySelectorAll('[data-icon]').forEach(n=>n.prepend(icon(n.dataset.icon)));
function expand(on){clearTimeout(closeTimer);$('rail').classList.toggle('open',on);$('railToggle').setAttribute('aria-expanded',on)}
function later(){clearTimeout(closeTimer);closeTimer=setTimeout(()=>{if(!library.open&&!menuId&&!$('sheet').open&&!$('rail').matches(':hover')&&!$('rail').contains(document.activeElement?.matches(':focus-visible')?document.activeElement:null))expand(false)},250)}
$('rail').onpointerenter=e=>{if(e.pointerType==='mouse')expand(true)};
$('rail').onpointerleave=later;
$('rail').onfocusin=e=>{if(e.target.matches(':focus-visible'))expand(true)};
$('rail').onfocusout=later;
$('railToggle').onclick=()=>expand(!$('rail').classList.contains('open'));
function renderRail(){const rows=scenarios.filter(s=>!disconnected.has(s.id)).map(s=>{const row=el('div',undefined,'row');row.classList.toggle('selected',s.id===selected);row.style.setProperty('--accent',s.color);const main=button('',()=>{selectScenario(s.id);$('draft').focus()},'scenario');main.title=s.name;main.setAttribute('aria-label',s.name);main.setAttribute('aria-pressed',selected===s.id);main.append(icon(s.icon),el('span',s.name));const more=button('···',e=>showMenu(s,e.currentTarget),'more');more.setAttribute('aria-label','Настройки — '+s.name);row.append(main,more);return row});$('scenarios').replaceChildren(...rows)}
function hideMenu(){menuId=null;$('menu').hidden=true;later()}
function showMenu(s,anchor){expand(true);menuId=s.id;const menu=$('menu');menu.replaceChildren();function add(name,fn){menu.append(button(name,()=>{anchor.focus();hideMenu();fn()}))}
 add('Редактировать',()=>editor(s));add('Дублировать',()=>commit([...scenarios,copyOf(s)]));add('Изменить цвет',()=>editor(s,true));add('Экспортировать',()=>download([s]));
 if(defaults(s.id))add('Восстановить стандартные настройки',()=>commit(scenarios.map(x=>x.id===s.id?{...defaults(s.id),createdAt:s.createdAt,updatedAt:stamp()}:x)));
 else add('Удалить',()=>{openSheet('Удалить сценарий?',anchor);$('sheetBody').append(el('p',s.name),actions('Удалить',()=>{if(commit(scenarios.filter(x=>x.id!==s.id))){if(selected===s.id)selected=null;closeSheet();renderChips()}}))});
 menu.hidden=false;const r=anchor.getBoundingClientRect();menu.style.left=Math.max(6,Math.min(innerWidth-menu.offsetWidth-8,r.right-8))+'px';menu.style.top=Math.max(5,Math.min(innerHeight-menu.offsetHeight-8,r.top))+'px';menu.firstChild.focus()}
let origin,anim,closing=false;
function openSheet(title,from){origin=from||document.activeElement;closing=false;hideMenu();expand(true);$('sheetTitle').textContent=title;$('sheetBody').replaceChildren();const msg=el('p','','error');msg.id='sheetNotice';msg.setAttribute('role','status');$('sheetBody').append(msg);if(!$('sheet').open)$('sheet').showModal();requestAnimationFrame(()=>morph(false))}
function morph(back){const sheet=$('sheet');anim?.cancel();const r=sheet.getBoundingClientRect(),a=(origin?.isConnected?origin:$('create')).getBoundingClientRect();const start={transform:'translate('+(a.left+Math.min(a.width,44)/2-r.left-r.width/2)+'px,'+(a.top+a.height/2-r.top-r.height/2)+'px) scale('+Math.min(1,36/r.width)+','+Math.min(1,36/r.height)+')',borderRadius:'50%',opacity:.5},end={transform:'none',borderRadius:'24px',opacity:1};anim=sheet.animate(back?[end,start]:[start,end],{duration:reduced()?0:405,easing:'cubic-bezier(.22,1,.36,1)'});return anim}
function closeSheet(){if(closing||!$('sheet').open)return;closing=true;morph(true).onfinish=()=>{$('sheet').close();closing=false;origin?.isConnected&&origin.focus();later()}}
$('dismiss').onclick=closeSheet;$('sheet').oncancel=e=>{e.preventDefault();closeSheet()};
function actions(label,fn){const box=el('div',undefined,'actions');box.append(button('Отмена',closeSheet,'action'),button(label,fn,'action primary'));return box}
let gesture=null;
function unlock(){if($('splash').inert)return;$('splash').inert=true;$('splash').classList.remove('dragging');$('splash').classList.add('opening');setTimeout(()=>{if(!$('splash').inert)return;$('splash').hidden=true;$('work').inert=false;$('draft').focus({preventScroll:true});if(startupIssue)notice(startupIssue)},reduced()?0:700)}
$('enter').onclick=unlock;$('splash').onpointerdown=e=>{gesture=e.clientY};$('splash').onpointermove=e=>{if(gesture===null)return;const d=gesture-e.clientY;if(d>4){$('splash').classList.add('dragging');$('splash').style.setProperty('--drag-y',-Math.min(d,innerHeight*.45)+'px')}};
window.addEventListener('pointerup',e=>{if(gesture!==null&&gesture-e.clientY>42)unlock();gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')});
$('splash').onpointercancel=()=>{gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')};
$('home').onclick=()=>{expand(false);$('work').inert=true;$('splash').hidden=false;$('splash').inert=false;requestAnimationFrame(()=>$('splash').classList.remove('opening'));$('enter').focus()};
document.addEventListener('keydown',e=>{if(!$('splash').inert&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key!=='Tab'){e.preventDefault();unlock();return}if(e.key==='Escape'&&!$('sheet').open&&!library.open){if(menuId)$('railToggle').focus();hideMenu();if($('history').classList.contains('open'))toggleHistory(false);expand(false)}});
document.addEventListener('pointerdown',e=>{if(library.open)return;if(!e.target.closest('#menu,.more')&&menuId)hideMenu();if(!e.target.closest('#history')&&$('history').classList.contains('open'))toggleHistory(false);if(!e.target.closest('#rail,#sheet,#menu')&&!$('sheet').open)expand(false)});


const shades=[['Серебристый','#A4A7B2'],['Серо-голубой','#8295AC'],['Серо-зелёный','#899D8C'],['Серо-фиолетовый','#968BAA'],['Серо-розовый','#AB929F'],['Серо-бирюзовый','#7E9E9B'],['Серо-коричневый','#A09085'],['Серо-янтарный','#AD987D'],['Серо-графитовый','#848590']];
function muted(value){const rgb=[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)),avg=rgb.reduce((a,b)=>a+b)/3;return '#'+rgb.map(c=>Math.round(85+.43*avg+.31*(c-avg)).toString(16).padStart(2,'0')).join('')}
function editor(s,colorFocus=false){const create=!s;const draft=s?{...s,description:s.description||descriptions[s.id]||''}:{id:uid(),name:'',description:'',prompt:'',outputFormat:'',color:shades[0][1],icon:'custom',isBuiltIn:false,createdAt:stamp(),updatedAt:stamp(),jurisdiction:'',sources:''};
 openSheet(create?'Создать сценарий':'Настройки сценария',create?$('create'):document.activeElement);
 const form=el('form',undefined,'fields');$('sheetBody').append(form);
 function field(key,title,placeholder,multi=false,required=false){const l=el('label',title),i=el(multi?'textarea':'input');i.className='field';i.name=key;i.placeholder=placeholder;i.value=draft[key];i.required=required;i.oninput=()=>{draft[key]=i.value;i.setCustomValidity('');preview()};l.append(i);form.append(l);return i}
 const name=field('name','Название сценария','Введите название сценария',false,true);
 form.append(el('div','Цвет сценария','label'));const palette=el('div',undefined,'palette');form.append(palette);
 const colorLabel=el('label','Свой HEX-цвет'),custom=el('input');custom.placeholder='#A4A7B2';custom.value=draft.color;colorLabel.append(custom);form.append(colorLabel);
 function choose(value){draft.color=value;custom.value=value;custom.setCustomValidity('');preview()}
 for(const [label,c] of shades){const sw=button('',()=>choose(c),'swatch');sw.title=label;sw.setAttribute('aria-label',label);sw.dataset.color=c;sw.style.background=c;palette.append(sw)}
 custom.oninput=()=>{if(hex(custom.value)){draft.color=muted(custom.value);custom.setCustomValidity('');preview()}else custom.setCustomValidity('Введите HEX-цвет из шести цифр.')};
 field('description','Описание сценария','Назначение сценария');const prompt=field('prompt','Инструкция для ИИ','Опишите, что должен делать ИИ при запуске этого сценария...',true,true);
 if(draft.icon==='law'||draft.sources||draft.jurisdiction){field('jurisdiction','Юрисдикция','Страна или регион');field('sources','Правовые источники','Акты, редакции и проверяемые источники',true)}
 field('outputFormat','Формат результата','Например, таблица замечаний');form.append(el('div','Предварительный просмотр','label'));const sample=el('div',undefined,'preview');form.append(sample);
 function preview(){sample.style.setProperty('--accent',draft.color);sample.replaceChildren(icon(draft.icon),el('span',draft.name||'Название сценария'));for(const sw of palette.children)sw.setAttribute('aria-pressed',sw.dataset.color===draft.color)}
 preview();const controls=actions(create?'Создать сценарий':'Сохранить',()=>{});controls.lastChild.onclick=null;controls.lastChild.type='submit';form.append(controls);form.onsubmit=e=>{e.preventDefault();for(const i of [name,prompt]){if(!i.value.trim()){i.setCustomValidity('Заполните это поле.');i.reportValidity();return}}draft.name=draft.name.trim();draft.updatedAt=stamp();if(commit(create?[...scenarios,draft]:scenarios.map(x=>x.id===draft.id?draft:x)))closeSheet()};(colorFocus?custom:name).focus()}
$('create').onclick=()=>editor();
$('exp').onclick=()=>{openSheet('Экспорт сценариев',$('exp'));const choices=[],box=$('sheetBody'),all=el('input');all.type='checkbox';all.checked=true;const label=el('label','Выбрать все','choice');label.prepend(all);box.append(label);all.onchange=()=>choices.forEach(([c])=>c.checked=all.checked);
 for(const s of scenarios){const l=el('label',s.name,'choice'),c=el('input');c.type='checkbox';c.checked=true;c.onchange=()=>{all.checked=choices.every(([i])=>i.checked);all.indeterminate=!all.checked&&choices.some(([i])=>i.checked)};l.prepend(c);box.append(l);choices.push([c,s])}
 box.append(actions('Экспортировать',()=>{const list=choices.filter(([c])=>c.checked).map(([,s])=>s);if(!list.length)return notice('Выберите хотя бы один сценарий.');download(list);closeSheet()}))};
$('imp').onclick=()=>{openSheet('Импорт сценариев',$('imp'));const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;const zone=button('Выберите JSON-файл или перетащите его сюда',()=>file.click(),'dropzone');$('sheetBody').append(zone,file);
 async function read(f){try{if(!f||f.size>8*1024*1024)throw Error('Выберите JSON-файл размером до 8 МБ.');const raw=await f.text();let data;try{data=JSON.parse(raw.replace(/^\uFEFF/,''))}catch{throw Error('Файл содержит некорректный JSON.')}const items=validate(data);if(zone.isConnected&&$('sheet').open)review(items)}catch(err){notice(err.message)}}
 file.onchange=()=>read(file.files[0]);zone.ondragover=e=>{e.preventDefault();zone.classList.add('over')};zone.ondragleave=()=>zone.classList.remove('over');zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');read(e.dataTransfer.files[0])}};
function review(items){const box=$('sheetBody');box.replaceChildren(el('p','Найдено сценариев: '+items.length));const note=el('p','','error');note.id='sheetNotice';note.setAttribute('role','status');box.append(note);
 const choices=items.map(s=>{const row=el('div',undefined,'importItem'),title=el('strong',s.name);title.style.color=s.color;row.append(title,el('p',s.prompt));const conflict=scenarios.some(x=>x.id===s.id);const select=el('select');if(conflict){row.append(el('p','Совпадает идентификатор существующего сценария.'));for(const [v,t] of [['skip','Пропустить'],['copy','Создать копию'],['replace','Заменить существующий']])select.add(new Option(t,v));select.setAttribute('aria-label','Конфликт — '+s.name);row.append(select)}box.append(row);return {s,select,conflict}});
 box.append(actions('Импортировать',()=>{const next=[...scenarios];for(const {s,select,conflict} of choices){if(!conflict)next.push({...s,isBuiltIn:false});else if(select.value==='copy')next.push(copyOf(s));else if(select.value==='replace'){const idx=next.findIndex(x=>x.id===s.id);next[idx]={...s,isBuiltIn:!!defaults(s.id),updatedAt:stamp()}}}if(commit(next))closeSheet()}))}


const connectionKey = 'dokozavr.disconnected.v1';
function readConnections() {
  try {
    const ids = JSON.parse(localStorage.getItem(connectionKey) || '[]');
    return new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
  } catch { return new Set(); }
}
let disconnected = readConnections();
const descriptions = {
  all: 'Комплексный анализ документа по пяти основным направлениям.',
  spell: 'Проверка грамотности, пунктуации и речевых ошибок.',
  logic: 'Анализ смысловых связей, последовательности изложения и построение интерактивной карты документа Logic Map.',
  links: 'Проверка дат, номеров, реквизитов и ссылок на нормативные документы.',
  shield: 'Выявление потенциальных коррупциогенных факторов.',
  law: 'Анализ возможных противоречий конституционным нормам и принципам.'
};
function syncConnected() {
  if (disconnected.has(selected)) selected = null;
  renderRail();
  renderChips();
}
function libraryRow(s) {
  const row = el('div', undefined, 'catalog-row');
  row.style.setProperty('--accent', s.color);
  const detail = button('', () => editor(s), 'catalog-detail');
  const tile = el('span', undefined, 'icon-tile');
  tile.append(icon(s.icon));
  const copy = el('span', undefined, 'catalog-copy');
  copy.append(el('strong', s.name), el('span', s.description || descriptions[s.id] || ''));
  detail.append(tile, copy);
  const toggle = el('input');
  toggle.type = 'checkbox';
  toggle.className = 'connection';
  toggle.checked = !disconnected.has(s.id);
  toggle.setAttribute('aria-label', 'На боковой панели — ' + s.name);
  toggle.onchange = () => {
    const next = new Set(disconnected);
    if (toggle.checked) next.delete(s.id); else next.add(s.id);
    try {
      localStorage.setItem(connectionKey, JSON.stringify([...next]));
      disconnected = next;
      syncConnected();
    } catch { toggle.checked = !toggle.checked; notice('Не удалось сохранить подключение.'); }
  };
  row.append(detail, toggle);
  return row;
}
function renderLibrary() {
  const query = $('libraryQuery').value.trim().toLocaleLowerCase('ru');
  const list = $('catalogList');
  list.replaceChildren();
  for (const [builtIn, title] of [[true, 'Встроенные'], [false, 'Кастомные']]) {
    const group = scenarios.filter(s => s.isBuiltIn === builtIn);
    const matches = group.filter(s => [s.name, s.description || descriptions[s.id] || ''].join(' ').toLocaleLowerCase('ru').includes(query));
    if (query && !matches.length) continue;
    const section = el('section');
    section.append(el('h3', title));
    const grid = el('div', undefined, 'catalog-grid');
    grid.append(...matches.map(libraryRow));
    section.append(grid);
    if (!builtIn && !group.length) section.append(el('p', 'В вашей библиотеке пока нет кастомных сценариев', 'catalog-empty'));
    list.append(section);
  }
  if (!list.childElementCount) list.append(el('p', 'По вашему запросу ничего не найдено.', 'catalog-empty'));
}
const library = $('library');
let libraryMotion, closingLibrary = false;
function animateLibrary(closing) {
  libraryMotion?.cancel();
  const surface = library.getBoundingClientRect();
  const source = $('libraryButton').getBoundingClientRect();
  const x = source.left + 24 - surface.left - surface.width / 2;
  const y = source.top + source.height / 2 - surface.top - surface.height / 2;
  const compact = { transform: 'translate('+x+'px,'+y+'px) scale('+44/surface.width+','+44/surface.height+')', borderRadius:'44px', opacity:0.65 };
  const full = { transform:'none', borderRadius:'32px', opacity:1 };
  libraryMotion = library.animate(closing ? [full,compact] : [compact,full], {
    duration: reduced() ? 0 : 510, easing: 'cubic-bezier(.22,1,.36,1)'
  });
  return libraryMotion;
}
function openLibrary() {
  if (library.open) return;
  toggleHistory(false);
  hideMenu();
  $('libraryQuery').value = '';
  $('libraryNotice').textContent = '';
  renderLibrary();
  library.showModal();
  library.classList.add('present');
  animateLibrary(false);
  $('libraryClose').focus({preventScroll:true});
}
function closeLibrary() {
  if (closingLibrary || !library.open || $('sheet').open) return;
  closingLibrary = true;
  library.classList.remove('present');
  animateLibrary(true).onfinish = () => {
    library.close();
    closingLibrary = false;
    $('libraryButton').focus({preventScroll:true});
  };
}
$('libraryButton').onclick = openLibrary;
$('libraryClose').onclick = closeLibrary;
library.oncancel = e => { e.preventDefault(); closeLibrary(); };
$('libraryQuery').oninput = renderLibrary;
window.addEventListener('storage', e => {
  if (e.key === connectionKey || e.key === null) {
    disconnected = readConnections();
    syncConnected();
    if (library.open) renderLibrary();
  }
});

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

const messagePrefix='dinocube.message.v1.',activeKey='dinocube.active.v1',entries=new Map(),drafts=new Map();
let room=uid(),phase='';
function ingest(key,raw){try{const m=JSON.parse(raw);if(typeof m?.room==='string'&&typeof m.text==='string'&&Number.isFinite(m.at))entries.set(key,m)}catch{}}
try{room=sessionStorage.getItem(activeKey)||room;for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k.startsWith(messagePrefix))ingest(k,localStorage.getItem(k))}}catch{startupIssue='Хранилище браузера недоступно. История доступна только в этой вкладке.'}
function addMessage(text,role,title='',color='',extra={}){const m={text,role,title,color,...extra,room,at:Date.now()},k=messagePrefix+uid();entries.set(k,m);try{localStorage.setItem(k,JSON.stringify(m));sessionStorage.setItem(activeKey,room)}catch{notice('Сообщение доступно только до закрытия страницы.')}renderThread();renderRooms()}
const formattedReplies = new Set();

function renderThread() {
  const log = $('log');
  for (const dispose of formattedReplies) dispose();
  formattedReplies.clear();
  const current = [...entries.values()].filter((m) => m.room === room).sort((a, b) => a.at - b.at);
  $('welcome').classList.toggle('gone', current.length > 0);
  log.replaceChildren(...current.map((m) => {
    const node = el('div', undefined, 'bubble' + (m.role === 'assistant' ? ' reply' : ''));
    if (m.title) {
      node.append(el('strong', m.role === 'assistant' ? m.title.replace(/^Dinocube(?= ·|$)/, 'Докозавр') : m.title));
      node.style.setProperty('--accent', hex(m.color) ? m.color : '#bcb9c9');
    }
    if (Array.isArray(m.sections) && m.sections.length) {
      for (const section of m.sections) {
        const heading = el('strong', section.name);
        heading.style.color = hex(section.color) ? section.color : '#bcb9c9';
        node.append(heading, el('p', section.text));
      }
    } else if (m.result || (m.generalChat && m.role === 'assistant')) {
      const body = el('div', m.text, 'dokozavr-markdown');
      node.append(body);
      import('./dokozavr-markdown.jsx').then(({ mountMarkdown }) => {
        if (!body.isConnected) return;
        const atEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
        formattedReplies.add(mountMarkdown(body, m.text));
        if (atEnd) log.scrollTop = log.scrollHeight;
      }).catch(() => { body.style.whiteSpace = 'pre-wrap'; });
    } else {
      node.append(document.createTextNode(m.text));
    }
    const map = readLogicMap(m.logicMap);
    if (map) node.append(logicMapView(map));
    if (m.result) node.append(resultDetails(m.result, m.request));
    return node;
  }));
  log.scrollTop = log.scrollHeight;
}
function renderRooms(){const rooms=new Map();for(const m of [...entries.values()].sort((a,b)=>a.at-b.at)){const first=rooms.get(m.room);rooms.set(m.room,{title:first?.title||m.text,at:m.at})}
 $('rooms').replaceChildren(...[...rooms].sort((a,b)=>b[1].at-a[1].at).map(([id,item])=>{const b=button(item.title.slice(0,82),()=>switchRoom(id));b.append(el('small',new Date(item.at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})));b.setAttribute('aria-current',room===id);return b}));if(!rooms.size)$('rooms').textContent='Пока нет сохранённых чатов.'}
function toggleHistory(open){$('history').classList.toggle('open',open);$('historyBody').inert=!open;$('historyToggle').setAttribute('aria-expanded',open);if(open)renderRooms();else if($('history').contains(document.activeElement))$('historyToggle').focus()}
$('historyToggle').onclick=()=>toggleHistory(!$('history').classList.contains('open'));let clearingChat=false;
$('fresh').onclick=async()=>{
 if(clearingChat||busy||loading)return;
 clearingChat=true;hideMenu();toggleHistory(false);expand(false);
 if(!reduced() && $('log').childElementCount){
   await $('log').animate([{opacity:1},{opacity:0}],{duration:150,easing:'ease-out'}).finished;
 }
 switchRoom(uid());clearingChat=false;
};
function switchRoom(id){if(loading||busy){notice('Дождитесь завершения операции.');return}drafts.set(room,{text:$('draft').value,documents,mentionIds,impact,selected});room=id;try{sessionStorage.setItem(activeKey,id)}catch{}const saved=drafts.get(id);$('draft').value=saved?.text||'';documents=saved?.documents??[];mentionIds=saved?.mentionIds??[];impact=saved?.impact??{};hidePicker();selected=disconnected.has(saved?.selected)?null:(saved?.selected||null);toggleHistory(false);renderThread();renderRail();renderChips();$('draft').focus()}
window.addEventListener('storage',e=>{if(e.key===null)entries.clear();else if(e.key.startsWith(messagePrefix)){if(e.newValue)ingest(e.key,e.newValue);else entries.delete(e.key)}else return;renderThread();renderRooms()});

const editorInput = $('draft');
const picker = $('composer-picker');
const documentLimit = 20;
const workflow = new Map();
const legacyOperations = { all: 'full_ai', spell: 'spelling', links: 'package', logic: 'full_ai' };
const roleLabels = {
  old_revision_id: 'Старая редакция',
  new_revision_id: 'Новая редакция',
  instruction_id: 'Связанная инструкция',
};
let pickerMode = null;

function currentScenario() {
  return scenarios.find(({ id }) => id === selected);
}

function selectScenario(id) {
  if (busy || loading) return;
  selected = id;
  impact = {};
  hidePicker();
  renderRail();
  renderChips();
}

async function loadWorkflow() {
  try {
    const catalog = await loadCatalog();
    const colors = { blue: '#8295ac', teal: '#7e9e9b', green: '#8fae8c', amber: '#ad987d', violet: '#968baa' };
    const icons = { search: 'links', summary: 'logic', package: 'links', spellcheck: 'spell', scan: 'all' };
    const known = new Map();
    for (const entry of catalog.builtins) {
      const { id, draft } = entry;
      workflow.set(id, entry);
      known.set(id, {
        id, name: draft.title, description: draft.description, prompt: draft.instruction || draft.description,
        outputFormat: '', color: colors[draft.color] || '#a4a7b2', icon: icons[draft.icon] || 'custom',
        isBuiltIn: true, createdAt: stamp(), updatedAt: stamp(), jurisdiction: '', sources: '',
      });
    }
    scenarios = [...known.values(), ...scenarios.filter(({ id }) => !known.has(id))];
    renderRail();
    if (library.open) renderLibrary();
  } catch (error) {
    startupIssue ||= error.message;
    if (!$('work').inert) notice(error.message);
  }
}

function sizeInput() {
  $('fresh').disabled = loading || busy;
  editorInput.style.height = 'auto';
  editorInput.style.height = Math.min(120, editorInput.scrollHeight) + 'px';
  $('send').disabled = loading || busy || !(editorInput.value.trim() || documents.length);
  $('attach').disabled = loading || busy;
}

function renderChips() {
  const box = $('chips');
  box.replaceChildren();
  function chip(name, key, color, remove) {
    const pill = el('div', undefined, 'chip');
    pill.style.setProperty('--accent', color);
    pill.append(icon(key), el('span', name));
    const close = button('×', remove);
    close.disabled = busy || loading;
    close.setAttribute('aria-label', 'Убрать — ' + name);
    pill.append(close);
    box.append(pill);
  }
  const scenario = currentScenario();
  if (scenario) chip('$' + scenario.name, scenario.icon, scenario.color, () => selectScenario(null));
  for (const doc of documents) {
    chip(documentLabel(doc), 'clip', '#b4b1bf', () => {
      documents = documents.filter(({ id }) => id !== doc.id);
      mentionIds = mentionIds.filter((id) => id !== doc.id);
      renderChips();
    });
    if (mentionIds.includes(doc.id)) {
      chip('@' + doc.title, 'clip', '#d5c0ff', () => {
        mentionIds = mentionIds.filter((id) => id !== doc.id);
        renderChips();
      });
    }
  }
  if (phase) {
    const status = el('span', phase, 'chip busy');
    status.setAttribute('role', 'status');
    box.append(status);
  }
  sizeInput();
}

function documentLabel(doc) {
  const title = doc.title || doc.id;
  return title.toLowerCase().endsWith('.' + doc.format) ? title : title + '.' + doc.format;
}

function hidePicker() {
  picker.hidden = true;
  pickerMode = null;
}

function showPicker(mode, title) {
  pickerMode = mode;
  picker.replaceChildren(el('strong', title));
  picker.hidden = false;
}

function activeToken() {
  const end = editorInput.selectionStart;
  const match = /(?:^|\s)([$@])([^\s$@]*)$/u.exec(editorInput.value.slice(0, end));
  return match && { kind: match[1], query: match[2], start: end - match[1].length - match[2].length, end };
}

function showSuggestions(token) {
  const isScenario = token.kind === '$';
  const query = token.query.toLocaleLowerCase('ru');
  showPicker('token', isScenario ? 'Выбрать сценарий' : 'Упомянуть документ');
  const options = isScenario
    ? scenarios.filter(({ id }) => !disconnected.has(id))
    : documents;
  for (const item of options.filter((item) => (item.name || item.title).toLocaleLowerCase('ru').includes(query))) {
    picker.append(button(token.kind + (item.name || documentLabel(item)), () => {
      editorInput.setRangeText('', token.start, token.end, 'end');
      if (isScenario) selectScenario(item.id);
      else {
        mentionIds = [...new Set([...mentionIds, item.id])];
        hidePicker();
        renderChips();
      }
      editorInput.focus();
    }));
  }
  if (picker.childElementCount === 1) {
    picker.append(el('p', isScenario ? 'Сценарии не найдены.' : 'Среди прикреплённых документов совпадений нет.'));
  }
}

function updateSuggestions() {
  sizeInput();
  if (busy || loading) return;
  const token = activeToken();
  if (token) showSuggestions(token);
  else if (pickerMode === 'token') hidePicker();
}

async function addDocuments(tasks) {
  const available = documentLimit - documents.length;
  if (!available) { notice('Можно прикрепить до 20 документов.'); return; }
  hidePicker();
  loading = true;
  phase = 'Прикрепляю документы…';
  renderChips();
  const problems = [];
  try {
    for (const task of tasks.slice(0, available)) {
      try {
        const doc = await task.load();
        documents = [...documents.filter(({ id }) => id !== doc.id), doc];
        if (task.recognize && doc.version) await queueRecognition(doc.id);
      } catch (error) {
        problems.push(error.message);
      }
    }
    if (tasks.length > available) problems.push('Можно прикрепить до 20 документов.');
    if (problems.length) notice(problems.join(' '));
  } finally {
    loading = false;
    phase = '';
    renderChips();
    editorInput.focus();
  }
}

$('attach').onclick = async () => {
  if (pickerMode === 'attach') { hidePicker(); return; }
  showPicker('attach', 'Прикрепить документ');
  const fromDisk = button('Загрузить PDF, DOCX или XLSX', () => $('doc').click());
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Найти ранее загруженный PDF';
  search.setAttribute('aria-label', search.placeholder);
  const matches = el('div');
  matches.append(el('p', 'Загружаю библиотеку…'));
  picker.append(fromDisk, search, matches);
  try {
    const library = await loadLibrary();
    function find() {
      const query = search.value.trim().toLocaleLowerCase('ru');
      const found = library
        .filter((doc) => !documents.some(({ id }) => id === doc.id)
          && (doc.title || doc.id).toLocaleLowerCase('ru').includes(query))
        .slice(0, 20);
      matches.replaceChildren(...found.map((doc) => button(doc.title || doc.id, () => addDocuments([{
        load: () => getDocument(doc.id),
        recognize: doc.ocr_status === 'not_indexed',
      }]))));
      if (!found.length) matches.append(el('p', 'Подходящих PDF нет.'));
    }
    search.oninput = find;
    find();
  } catch (error) {
    matches.replaceChildren(el('p', error.message));
  }
};

$('doc').onchange = () => {
  const files = Array.from($('doc').files);
  $('doc').value = '';
  if (files.length) addDocuments(files.map((file) => ({ load: () => upload(file) })));
};

editorInput.oninput = updateSuggestions;
editorInput.onclick = updateSuggestions;
editorInput.onkeydown = (event) => {
  if (event.isComposing) return;
  if (event.key === 'Escape' && pickerMode) { event.preventDefault(); hidePicker(); return; }
  if (event.key === 'ArrowDown' && pickerMode === 'token') {
    event.preventDefault();
    picker.querySelector('button')?.focus();
    return;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    if (pickerMode === 'token') picker.querySelector('button')?.click();
    else run();
  }
};
picker.onkeydown = (event) => {
  if (event.key === 'Escape') { event.preventDefault(); hidePicker(); editorInput.focus(); return; }
  if (pickerMode !== 'token' || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...picker.querySelectorAll('button')];
  const next = buttons.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
  (buttons[next] || editorInput).focus();
};
document.addEventListener('pointerdown', (event) => {
  if (pickerMode && !picker.contains(event.target) && !$('composer').contains(event.target)) hidePicker();
});
$('composer').onsubmit = (event) => { event.preventDefault(); run(); };

function chooseRoles() {
  showPicker('roles', 'Назначьте роли трём PDF');
  const pdfs = documents.filter(({ format }) => format === 'pdf');
  const controls = Object.entries(roleLabels).map(([key, title]) => {
    const label = el('label', title);
    const input = el('select');
    input.append(new Option('Выберите PDF', ''), ...pdfs.map((doc) => new Option(documentLabel(doc), doc.id)));
    input.value = impact[key] || '';
    label.append(input);
    picker.append(label);
    return [key, input];
  });
  picker.append(button('Проверить изменение', () => {
    impact = Object.fromEntries(controls.map(([key, input]) => [key, input.value]));
    const picks = Object.values(impact);
    if (picks.includes('') || new Set(picks).size !== 3) { notice('Выберите три разных PDF.'); return; }
    hidePicker();
    run();
  }));
  controls[0][1].focus();
}

function resultDetails(result, request) {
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

function approveTransfer(preview) {
  const dialog = $('transfer-consent');
  $('transfer-preview').textContent = preview;
  dialog.returnValue = 'cancel';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'approve'), { once: true });
    dialog.showModal();
  });
}

function noteProgress(progress) {
  phase = progress?.total ? `Обрабатываю документы · ${progress.completed} / ${progress.total}` : 'Обрабатываю документы…';
  renderChips();
}

function addResult(result, scenario, request) {
  const text = result.markdown?.trim() || result.summary?.trim();
  if (!text) throw new Error('Ответ пуст. Нужна ручная сверка.');
  addMessage(text, 'assistant', scenario?.name || 'Докозавр', scenario?.color, { result, request });
}

async function sendExcerpt(source, request) {
  if (busy || loading) return;
  const question = request.query ? '\n\nЗапрос: ' + request.query : '';
  busy = true;
  renderChips();
  try {
    if (!await approveTransfer(`Отправить запрос и эту выдержку из «${source.title}»?\n\n${source.quote}${question}`)) return;
    noteProgress();
    const next = { ...request, permissions: { allow_model: true, excerpt_ids: [source.id] } };
    addResult(await runScenario(next, noteProgress), { name: 'DeepSeek' }, next);
  } catch (error) {
    notice(error.message);
  } finally {
    busy = false;
    phase = '';
    renderChips();
  }
}

async function sendGeneralChat(text, scenario) {
  const instruction = scenario && !scenario.isBuiltIn
    ? [scenario.prompt, scenario.outputFormat, scenario.jurisdiction, scenario.sources].filter(Boolean).join('\n')
    : '';
  const content = [instruction, text].filter(Boolean).join('\n\n');
  if (content.length > 4000) throw new Error('Сократите сообщение до 4000 символов вместе с инструкцией сценария.');
  const history = [...entries.values()]
    .filter((message) => message.room === room && message.generalChat && message.text.length <= 4000)
    .sort((a, b) => a.at - b.at).slice(-8)
    .map(({ role, text: message }) => ({ role, content: message }));
  const messages = [...history, { role: 'user', content }];
  const preview = messages.map((message) => (message.role === 'user' ? 'Вы: ' : 'DeepSeek: ') + message.content).join('\n\n');
  if (!await approveTransfer('Отправить в DeepSeek эти сообщения?\n\n' + preview)) return;
  phase = 'Жду ответ DeepSeek…';
  renderChips();
  const reply = await sendChat(messages);
  if (!reply.text?.trim()) throw new Error('DeepSeek вернул пустой ответ.');
  editorInput.value = '';
  addMessage(text, 'user', scenario?.name, scenario?.color, { generalChat: true });
  addMessage(reply.text, 'assistant', 'DeepSeek', scenario?.color, { generalChat: true });
}

async function run() {
  if (clearingChat || busy || loading) return;
  const text = editorInput.value.trim();
  const scenario = currentScenario();
  if (!text && !documents.length) return;
  if (/(?:^|\s)[$@]\w*/u.test(text)) {
    notice('Выберите сценарий через $ или документ через @ из подсказок.');
    return;
  }
  const id = workflow.has(selected) ? selected : legacyOperations[selected] || (documents.length && !scenario?.isBuiltIn ? (scenario ? 'summary' : 'search') : null);
  if (scenario?.isBuiltIn && !id) {
    notice('Для этой проверки нет серверного сценария. Выберите доступный сценарий через $.');
    return;
  }
  if (id === 'change_impact') {
    if (mentionIds.length) { notice('Уберите метки @ и назначьте три PDF по ролям.'); return; }
    const choices = Object.values(impact);
    if (choices.length !== 3 || new Set(choices).size !== 3 || choices.some((item) => !documents.some((doc) => item === doc.id))) {
      chooseRoles();
      return;
    }
  }
  hidePicker();
  busy = true;
  renderChips();
  try {
    if (!documents.length && !id) { await sendGeneralChat(text, scenario); return; }
    const spec = workflow.get(id);
    if (!spec) throw new Error('Каталог сценариев недоступен. Обновите страницу.');
    if (!spec.available) throw new Error(spec.unavailable_reasons?.join(' ') || 'Сценарий недоступен.');
    const requestedIds = id === 'change_impact' ? Object.values(impact) : mentionIds;
    const scope = documents.filter(({ id }) => !requestedIds.length || requestedIds.includes(id));
    if (scope.length < spec.min_documents || scope.length > spec.max_documents) {
      throw new Error(`«${spec.draft.title}» требует документов: ${spec.min_documents}–${spec.max_documents}.`);
    }
    if (scope.length && !scope.some((doc) => spec.draft.formats.includes(doc.format))) {
      throw new Error('Допустимые форматы: ' + spec.draft.formats.map((format) => format.toUpperCase()).join(', ') + '.');
    }
    if (id === 'search' && !text) throw new Error('Введите вопрос по документам.');
    const document_ids = documents.map(({ id }) => id);
    if (id !== 'spelling') {
      await waitForRecognition(scope.filter(({ format }) => format === 'pdf').map(({ id }) => id), () => {
        phase = 'Распознаю PDF…';
        renderChips();
      });
    }
    const fresh = await freshDocuments(document_ids);
    documents = fresh;
    const scoped = fresh.filter((doc) => scope.some(({ id }) => id === doc.id));
    const permissions = {};
    if (id === 'full_ai') {
      const [pdf] = scoped;
      if (!pdf?.version) throw new Error(pdf?.reason || 'Версия PDF недоступна.');
      if (!await approveTransfer(`Отправить в DeepSeek доступный текст текущей версии «${documentLabel(pdf)}» и запрос?\n\n${text}`)) return;
      permissions.allow_model = true;
      permissions.full_text = { document_id: pdf.id, version: pdf.version, approved: true };
    }
    if (id === 'consultation' && !scoped.length) {
      if (!text || text.length > 1000) throw new Error('Введите публичный вопрос длиной до 1000 символов.');
      if (!await approveTransfer('Отправить этот публичный вопрос в веб-поиск DeepSeek?\n\n' + text)) return;
      permissions.allow_web = true;
    }
    const query = scenario && !scenario.isBuiltIn && !workflow.has(scenario.id)
      ? [scenario.prompt, text].filter(Boolean).join('\n\n') : text;
    if (query.length > 4000) throw new Error('Сократите запрос до 4000 символов.');
    const request = {
      scenario_id: id, query, document_ids, mention_ids: mentionIds, permissions,
      versions: Object.fromEntries(scoped.filter(({ version }) => version).map((doc) => [doc.id, doc.version])),
      ...(permissions.allow_web && { public_query: text }),
      ...(id === 'change_impact' && { change_impact: impact }),
      ...(scenario?.id === 'logic' && { parameters: [{ id: 'full_ai', categories: ['contradictions', 'ambiguity', 'references'] }] }),
    };
    editorInput.value = '';
    const attachments = scoped.map((doc) => (mentionIds.includes(doc.id) ? '@' : '📎 ') + documentLabel(doc));
    addMessage([text, ...attachments].filter(Boolean).join('\n'), 'user', scenario && '$' + scenario.name, scenario?.color);
    noteProgress();
    addResult(await runScenario(request, noteProgress), scenario, request);
  } catch (error) {
    addMessage(error.message, 'assistant', 'Докозавр', scenario?.color);
  } finally {
    phase = '';
    busy = false;
    renderChips();
  }
}

renderRail();
renderThread();
renderChips();
loadWorkflow();
