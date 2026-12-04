import {
  freshDocuments, getDocument, loadCatalog, loadCustom, loadLibrary, loadRecognition, queueRecognition,
  runScenario, saveScenario, searchLibrary, upload, waitForRecognition,
} from "./dokozavr-api.js";
import { impactRoles, tasksPrompt } from "./scenario-fields.js";
import { renderResult, renderLibraryResult } from "./dokozavr-result.js";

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
function commit(next){try{localStorage.setItem(modelKey,JSON.stringify(packet(next.filter(({ id }) => !workflow.has(id)))));scenarios=next;if(library.open)renderLibrary();renderRail();renderChips();return true}catch{notice('Не удалось сохранить сценарии в хранилище браузера.');return false}}
function copyOf(s){return {...s,id:uid(),name:s.name+' (копия)',isBuiltIn:false,createdAt:stamp(),updatedAt:stamp()}}
function download(list){const url=URL.createObjectURL(new Blob([JSON.stringify(packet(list),null,2)],{type:'application/json'}));const a=el('a');a.href=url;a.download='докозавр-сценарии.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)}


let selected=null, documents=[], mentionIds=[], impact={}, loading=false, busy=false, closeTimer,toastTimer;
const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
function notice(message){const target=$('sheet').open?$('sheetNotice'):library.open?$('libraryNotice'):$('toast');target.textContent=message;clearTimeout(toastTimer);toastTimer=setTimeout(()=>target.textContent='',5500)}
document.querySelectorAll('[data-icon]').forEach(n=>n.prepend(icon(n.dataset.icon)));
function expand(on){clearTimeout(closeTimer);$('rail').classList.toggle('open',on);$('railToggle').setAttribute('aria-expanded',on)}
function later(){clearTimeout(closeTimer);closeTimer=setTimeout(()=>{if(!library.open&&!$('sheet').open&&!$('rail').matches(':hover')&&!$('rail').contains(document.activeElement?.matches(':focus-visible')?document.activeElement:null))expand(false)},250)}
$('rail').onpointerenter=e=>{if(e.pointerType==='mouse')expand(true)};
$('rail').onpointerleave=later;
$('rail').onfocusin=e=>{if(e.target.matches(':focus-visible'))expand(true)};
$('rail').onfocusout=later;
$('railToggle').onclick=()=>expand(!$('rail').classList.contains('open'));
function renderRail(){const rows=launchChoices().map(s=>{const row=el('div',undefined,'row');row.classList.toggle('selected',s.id===currentId());row.style.setProperty('--accent',s.color);const main=button('',()=>{selectScenario(s.id);focusComposer()},'scenario');const reason=workflow.get(s.id).unavailable_reasons?.join(' ');main.title=reason?s.name+' · '+reason:s.name;main.setAttribute('aria-label',s.name);main.setAttribute('aria-pressed',selected===s.id);main.append(icon(s.icon),el('span',s.name));row.append(main);return row});$('scenarios').replaceChildren(...rows)}
let origin,anim,closing=false;
function openSheet(title,from){origin=from||document.activeElement;closing=false;expand(true);$('sheetTitle').textContent=title;$('sheetBody').replaceChildren();const msg=el('p','','error');msg.id='sheetNotice';msg.setAttribute('role','status');$('sheetBody').append(msg);if(!$('sheet').open)$('sheet').showModal();requestAnimationFrame(()=>morph(false))}
function morph(back){const sheet=$('sheet');anim?.cancel();const r=sheet.getBoundingClientRect(),a=(origin?.isConnected?origin:$('create')).getBoundingClientRect();const start={transform:'translate('+(a.left+Math.min(a.width,44)/2-r.left-r.width/2)+'px,'+(a.top+a.height/2-r.top-r.height/2)+'px) scale('+Math.min(1,36/r.width)+','+Math.min(1,36/r.height)+')',borderRadius:'50%',opacity:.5},end={transform:'none',borderRadius:'24px',opacity:1};anim=sheet.animate(back?[end,start]:[start,end],{duration:reduced()?0:405,easing:'cubic-bezier(.22,1,.36,1)'});return anim}
function closeSheet(){if(closing||!$('sheet').open)return;closing=true;morph(true).onfinish=()=>{$('sheet').close();closing=false;origin?.isConnected&&origin.focus();later()}}
$('dismiss').onclick=closeSheet;$('sheet').oncancel=e=>{e.preventDefault();closeSheet()};
function actions(label,fn){const box=el('div',undefined,'actions');box.append(button('Отмена',closeSheet,'action'),button(label,fn,'action primary'));return box}
let gesture=null;
function unlock(){if($('splash').inert)return;$('splash').inert=true;$('splash').classList.remove('dragging');$('splash').classList.add('opening');setTimeout(()=>{if(!$('splash').inert)return;$('splash').hidden=true;$('work').inert=false;focusComposer();if(startupIssue)notice(startupIssue)},reduced()?0:700)}
$('enter').onclick=unlock;$('splash').onpointerdown=e=>{gesture=e.clientY};$('splash').onpointermove=e=>{if(gesture===null)return;const d=gesture-e.clientY;if(d>4){$('splash').classList.add('dragging');$('splash').style.setProperty('--drag-y',-Math.min(d,innerHeight*.45)+'px')}};
window.addEventListener('pointerup',e=>{if(gesture!==null&&gesture-e.clientY>42)unlock();gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')});
$('splash').onpointercancel=()=>{gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')};
$('home').onclick=()=>{expand(false);$('work').inert=true;$('splash').hidden=false;$('splash').inert=false;requestAnimationFrame(()=>$('splash').classList.remove('opening'));$('enter').focus()};
document.addEventListener('keydown',e=>{if(!$('splash').inert&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key!=='Tab'){e.preventDefault();unlock();return}if(e.key==='Escape'&&!$('sheet').open&&!library.open){if($('history').classList.contains('open'))toggleHistory(false);expand(false)}});
document.addEventListener('pointerdown',e=>{if(library.open)return;if(!e.target.closest('#history')&&$('history').classList.contains('open'))toggleHistory(false);if(!e.target.closest('#rail,#sheet')&&!$('sheet').open)expand(false)});


const shades=[['Серебристый','#A4A7B2'],['Серо-голубой','#8295AC'],['Серо-зелёный','#899D8C'],['Серо-фиолетовый','#968BAA'],['Серо-розовый','#AB929F'],['Серо-бирюзовый','#7E9E9B'],['Серо-коричневый','#A09085'],['Серо-янтарный','#AD987D'],['Серо-графитовый','#848590']];
function muted(value){const rgb=[1,3,5].map(i=>parseInt(value.slice(i,i+2),16)),avg=rgb.reduce((a,b)=>a+b)/3;return '#'+rgb.map(c=>Math.round(85+.43*avg+.31*(c-avg)).toString(16).padStart(2,'0')).join('')}
function editor(s){const draft={...s,description:s.description||descriptions[s.id]||''};
 openSheet('Настройки прототипа',document.activeElement);
 const form=el('form',undefined,'fields');$('sheetBody').append(form);
 function field(key,title,placeholder,multi=false,required=false){const l=el('label',title),i=el(multi?'textarea':'input');i.className='field';i.name=key;i.placeholder=placeholder;i.value=draft[key];i.required=required;i.oninput=()=>{draft[key]=i.value;i.setCustomValidity('');preview()};l.append(i);form.append(l);return i}
 const name=field('name','Название сценария','Введите название сценария',false,true);
 form.append(el('div','Цвет сценария','label'));const palette=el('div',undefined,'palette');form.append(palette);
 const colorLabel=el('label','Свой HEX-цвет'),custom=el('input');custom.placeholder='#A4A7B2';custom.value=draft.color;colorLabel.append(custom);form.append(colorLabel);
 function choose(value){draft.color=value;custom.value=value;custom.setCustomValidity('');preview()}
 for(const [label,c] of shades){const sw=button('',()=>choose(c),'swatch');sw.title=label;sw.setAttribute('aria-label',label);sw.dataset.color=c;sw.style.background=c;palette.append(sw)}
 custom.oninput=()=>{if(hex(custom.value)){draft.color=muted(custom.value);custom.setCustomValidity('');preview()}else custom.setCustomValidity('Введите HEX-цвет из шести цифр.')};
 field('description','Описание сценария','Назначение сценария');const prompt=field('prompt','Инструкция для ИИ','Опишите, что должен делать ИИ при запуске этого сценария...',true,true);
 field('jurisdiction','Юрисдикция','Страна или регион');field('sources','Правовые источники','Акты, редакции и проверяемые источники',true);
 field('outputFormat','Формат результата','Например, таблица замечаний');form.append(el('div','Предварительный просмотр','label'));const sample=el('div',undefined,'preview');form.append(sample);
 function preview(){sample.style.setProperty('--accent',draft.color);sample.replaceChildren(icon(draft.icon),el('span',draft.name||'Название сценария'));for(const sw of palette.children)sw.setAttribute('aria-pressed',sw.dataset.color===draft.color)}
 preview();const controls=actions('Сохранить настройки',()=>{});controls.lastChild.onclick=null;controls.lastChild.type='submit';form.append(controls);form.onsubmit=e=>{e.preventDefault();for(const i of [name,prompt]){if(!i.value.trim()){i.setCustomValidity('Заполните это поле.');i.reportValidity();return}}draft.name=draft.name.trim();draft.updatedAt=stamp();if(commit(scenarios.map(x=>x.id===draft.id?draft:x)))closeSheet()};name.focus();
 if (workflow.has('summary')) form.append(button('Перенести в сценарий сервера', () => migrateScenario(draft), 'action'));
}

function migrateScenario(preset) {
  openSheet('Перенос настроек сценария', origin);
  const form = el('form', undefined, 'fields');
  const label = el('label', 'Серверная операция');
  const select = el('select');
  const options = ['summary', 'search', 'full_ai'].filter((id) => workflow.get(id)?.available);
  select.append(...options.map((id) => new Option(modes[id][0], id)));
  label.append(select);
  const instruction = [
    preset.prompt.trim(),
    preset.outputFormat.trim() && 'Формат результата: ' + preset.outputFormat.trim(),
    preset.jurisdiction.trim() && 'Юрисдикция: ' + preset.jurisdiction.trim(),
    preset.sources.trim() && 'Правовые источники: ' + preset.sources.trim(),
  ].filter(Boolean).join('\n\n');
  const titleLabel = el('label', 'Название');
  const title = el('input');
  title.value = preset.name;
  title.required = true;
  title.maxLength = 100;
  titleLabel.append(title);
  const instructionLabel = el('label', 'Инструкция');
  const text = el('textarea');
  text.value = instruction;
  text.maxLength = 1800;
  text.required = true;
  instructionLabel.append(text);
  const controls = actions('Сохранить на сервере', () => {});
  const submit = controls.lastChild;
  submit.type = 'submit';
  form.append(label, titleLabel, instructionLabel, controls);
  $('sheetBody').append(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (text.value.trim().length > 1800) { notice('Сократите инструкцию до 1800 символов.'); return; }
    submit.disabled = true;
    try {
      const spec = workflow.get(select.value);
      await saveScenario({
        title: title.value, description: preset.description.slice(0, 500), instruction: text.value,
        operations: [{ id: select.value }], formats: spec.draft.formats, icon: spec.draft.icon, color: spec.draft.color,
      });
      await loadWorkflow();
      closeSheet();
    } catch (error) {
      notice(error.message);
    } finally {
      submit.disabled = false;
    }
  };
}
$('create').onclick=()=>{location.href='/workspace.html#/scenarios'};
$('exp').onclick=()=>{openSheet('Экспорт сценариев',$('exp'));const choices=[],box=$('sheetBody'),all=el('input');all.type='checkbox';all.checked=true;const label=el('label','Выбрать все','choice');label.prepend(all);box.append(label);all.onchange=()=>choices.forEach(([c])=>c.checked=all.checked);
 for(const s of scenarios.filter(({ id }) => !workflow.has(id))){const l=el('label',s.name,'choice'),c=el('input');c.type='checkbox';c.checked=true;c.onchange=()=>{all.checked=choices.every(([i])=>i.checked);all.indeterminate=!all.checked&&choices.some(([i])=>i.checked)};l.prepend(c);box.append(l);choices.push([c,s])}
 box.append(actions('Экспортировать',()=>{const list=choices.filter(([c])=>c.checked).map(([,s])=>s);if(!list.length)return notice('Выберите хотя бы один сценарий.');download(list);closeSheet()}))};
$('imp').onclick=()=>{openSheet('Импорт сценариев',$('imp'));const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;const zone=button('Выберите JSON-файл или перетащите его сюда',()=>file.click(),'dropzone');$('sheetBody').append(zone,file);
 async function read(f){try{if(!f||f.size>8*1024*1024)throw Error('Выберите JSON-файл размером до 8 МБ.');const raw=await f.text();let data;try{data=JSON.parse(raw.replace(/^\uFEFF/,''))}catch{throw Error('Файл содержит некорректный JSON.')}const items=validate(data);if(zone.isConnected&&$('sheet').open)review(items)}catch(err){notice(err.message)}}
 file.onchange=()=>read(file.files[0]);zone.ondragover=e=>{e.preventDefault();zone.classList.add('over')};zone.ondragleave=()=>zone.classList.remove('over');zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');read(e.dataTransfer.files[0])}};
function review(items){const box=$('sheetBody');box.replaceChildren(el('p','Найдено сценариев: '+items.length));const note=el('p','','error');note.id='sheetNotice';note.setAttribute('role','status');box.append(note);
 const choices=items.map(s=>{const row=el('div',undefined,'importItem'),title=el('strong',s.name);title.style.color=s.color;row.append(title,el('p',s.prompt));const conflict=scenarios.some(x=>x.id===s.id);const select=el('select');if(conflict){row.append(el('p','Совпадает идентификатор существующего сценария.'));for(const [v,t] of [['skip','Пропустить'],['copy','Создать копию'],['replace','Заменить существующий']])select.add(new Option(t,v));select.setAttribute('aria-label','Конфликт — '+s.name);row.append(select)}box.append(row);return {s,select,conflict}});
 box.append(actions('Импортировать',()=>{const next=[...scenarios];for(const {s,select,conflict} of choices){if(!conflict)next.push({...s,isBuiltIn:false});else if(select.value==='copy')next.push(copyOf(s));else if(select.value==='replace'&&!workflow.has(s.id)){const idx=next.findIndex(x=>x.id===s.id);next[idx]={...s,isBuiltIn:!!defaults(s.id),updatedAt:stamp()}}}if(commit(next))closeSheet()}))}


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
  const live = workflow.get(s.id);
  const detail = button('', () => {
    if (!live) { editor(s); return; }
    closeLibrary();
    selectScenario(s.id);
  }, 'catalog-detail');
  const tile = el('span', undefined, 'icon-tile');
  tile.append(icon(s.icon));
  const copy = el('span', undefined, 'catalog-copy');
  copy.append(el('strong', s.name), el('span', s.description || descriptions[s.id] || ''));
  if (!live) copy.append(el('span', 'Сохранённые настройки прототипа · запуск недоступен'));
  else if (!live.available) copy.append(el('span', live.unavailable_reasons.join(' ')));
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
  row.append(detail);
  if (live) row.append(toggle);
  return row;
}
function renderLibrary() {
  const query = $('libraryQuery').value.trim().toLocaleLowerCase('ru');
  const list = $('catalogList');
  list.replaceChildren();
  for (const [include, title] of [
    [s => workflow.has(s.id) && s.isBuiltIn, 'Встроенные'],
    [s => workflow.has(s.id) && !s.isBuiltIn, 'Пользовательские'],
    [s => !workflow.has(s.id) && !s.isBuiltIn, 'Настройки прототипа'],
  ]) {
    const group = scenarios.filter(include);
    if (!group.length) continue;
    const matches = group.filter(s => [s.name, s.description || descriptions[s.id] || ''].join(' ').toLocaleLowerCase('ru').includes(query));
    if (query && !matches.length) continue;
    const section = el('section');
    section.append(el('h3', title));
    const grid = el('div', undefined, 'catalog-grid');
    grid.append(...matches.map(libraryRow));
    section.append(grid);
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

function renderMarkdown(text) {
  const body = el('div', text, 'dokozavr-markdown');
  import('./dokozavr-markdown.jsx').then(({ mountMarkdown }) => {
    if (!body.isConnected) return;
    const log = $('log');
    const atEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
    formattedReplies.add(mountMarkdown(body, text));
    if (atEnd) log.scrollTop = log.scrollHeight;
  }).catch(() => { body.style.whiteSpace = 'pre-wrap'; });
  return body;
}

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
    } else if ((!m.request && m.result) || (m.generalChat && m.role === 'assistant')) {
      node.append(renderMarkdown(m.text));
    } else if (!m.result) {
      node.append(document.createTextNode(m.text));
    }
    const map = readLogicMap(m.logicMap);
    if (map) node.append(logicMapView(map));
    if (m.result) node.append(renderResult(m.result, m.request, m.runState, modelAvailable ? sendExcerpt : null, renderMarkdown, m.documentNames));
    if (m.libraryResult) node.append(renderLibraryResult(m.libraryResult, attachSearchResult));
    return node;
  }));
  log.scrollTop = log.scrollHeight;
  const last = log.lastElementChild;
  if (last?.classList.contains('reply') && last.offsetHeight > log.clientHeight) {
    log.scrollTop += last.getBoundingClientRect().top - log.getBoundingClientRect().top;
  }
}
function renderRooms(){const rooms=new Map();for(const m of [...entries.values()].sort((a,b)=>a.at-b.at)){const first=rooms.get(m.room);rooms.set(m.room,{title:first?.title||m.text,at:m.at})}
 $('rooms').replaceChildren(...[...rooms].sort((a,b)=>b[1].at-a[1].at).map(([id,item])=>{const b=button(item.title.slice(0,82),()=>switchRoom(id));b.append(el('small',new Date(item.at).toLocaleString('ru-RU',{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})));b.setAttribute('aria-current',room===id);return b}));if(!rooms.size)$('rooms').textContent='Пока нет сохранённых чатов.'}
function toggleHistory(open){$('history').classList.toggle('open',open);$('historyBody').inert=!open;$('historyToggle').setAttribute('aria-expanded',open);if(open)renderRooms();else if($('history').contains(document.activeElement))$('historyToggle').focus()}
$('historyToggle').onclick=()=>toggleHistory(!$('history').classList.contains('open'));let clearingChat=false;
$('fresh').onclick=async()=>{
 if(clearingChat||busy||loading)return;
 clearingChat=true;toggleHistory(false);expand(false);
 if(!reduced() && $('log').childElementCount){
   await $('log').animate([{opacity:1},{opacity:0}],{duration:150,easing:'ease-out'}).finished;
 }
 switchRoom(uid());clearingChat=false;
};
function switchRoom(id){if(loading||busy){notice('Дождитесь завершения операции.');return}drafts.set(room,{text:$('draft').value,documents,mentionIds,impact,selected,summaryFormat,attachmentIssues});room=id;try{sessionStorage.setItem(activeKey,id)}catch{}const saved=drafts.get(id);$('draft').value=saved?.text||'';documents=saved?.documents??[];mentionIds=saved?.mentionIds??[];impact=saved?.impact??{};summaryFormat=saved?.summaryFormat||'overview';attachmentIssues=saved?.attachmentIssues||[];hidePicker();selected=disconnected.has(saved?.selected)?null:(saved?.selected||null);toggleHistory(false);renderThread();renderRail();renderChips();refreshRecognition();focusComposer()}
window.addEventListener('storage',e=>{if(e.key===null)entries.clear();else if(e.key.startsWith(messagePrefix)){if(e.newValue)ingest(e.key,e.newValue);else entries.delete(e.key)}else return;renderThread();renderRooms()});

const editorInput = $('draft');
const picker = $('composer-picker');
const documentLimit = 20;
const workflow = new Map();
const modes = {
  search: ['Поиск', 'Номер документа или вопрос', 'Поиск по библиотеке или прикреплённым PDF, DOCX и XLSX.', 'Найти'],
  summary: ['Сводка', 'Уточнение (необязательно)', 'Прикрепите PDF, DOCX или XLSX.', 'Собрать сводку'],
  package: ['Проверка комплекта', '', 'Прикрепите PDF акта и приложений. Проверка выполняется локально.', 'Проверить комплект'],
  change_impact: ['Сверка срока', '', 'Прикрепите три PDF и назначьте роли. Сравнение выполняется локально.', 'Сверить срок'],
  consultation: ['Консультация', 'Вопрос', 'Прикрепите документы для поиска по ним или задайте публичный вопрос для веб-поиска DeepSeek.', 'Получить консультацию'],
  spelling: ['Орфография', '', 'Прикрепите PDF с исходным текстовым слоем. Проверка выполняется локально.', 'Проверить орфографию'],
  full_ai: ['Полная ИИ-проверка', 'Уточнение (необязательно)', 'Выберите один PDF. Перед запуском подтвердите отправку его текста в DeepSeek.', 'Проверить с DeepSeek'],
};
const formatsLabel = (formats) => formats.map((format) => format.toUpperCase()).join(', ');
let pickerMode = null, summaryFormat = 'overview', attachmentIssues = [];
let catalogIssue = 'Загружаю каталог сценариев…', modelAvailable = false, modelIssue = '';
let recognition = new Map(), recognitionIssue = '', recognitionTimer;

const launchChoices = () => scenarios.filter(({ id }) => workflow.has(id) && !disconnected.has(id));
const currentId = () => workflow.has(selected) ? selected : 'search';
const currentScenario = () => scenarios.find(({ id }) => id === currentId() && workflow.has(id));
const mode = () => modes[currentId()] || ['', 'Уточнение (необязательно)', currentScenario()?.description, 'Запустить сценарий'];
const roleValues = () => impactRoles.map(([key]) => impact[key]);
const accepts = (doc) => workflow.get(currentId())?.draft.formats.includes(doc.format);
const scope = () => {
  const ids = currentId() === 'change_impact' ? roleValues() : mentionIds;
  return documents.filter(({ id }) => !ids.length || ids.includes(id));
};

function selectScenario(id) {
  if (busy || loading || (id && !workflow.has(id))) return;
  selected = id;
  attachmentIssues = [];
  if (id === 'change_impact') mentionIds = [];
  hidePicker();
  renderRail();
  renderChips();
  refreshRecognition();
}

function focusComposer() {
  const target = editorInput.hidden ? $('scenario-options').querySelector('select') || $('attach') : editorInput;
  target.focus({ preventScroll: true });
}

async function loadWorkflow() {
  try {
    const catalog = await loadCatalog();
    const custom = await loadCustom().catch((error) => { notice(error.message); return []; });
    const definitions = new Map(catalog.operations.map((entry) => [entry.id, entry]));
    modelAvailable = catalog.wizard === 'available';
    modelIssue = catalog.wizard_unavailable_reason;
    const entries = [...catalog.builtins, ...custom.map(({ id, ...draft }) => {
      const operations = draft.operations.map((operation) => definitions.get(operation.id));
      const unavailable = operations.filter((operation) => !operation?.available);
      return {
        id, draft, operations, available: !unavailable.length,
        unavailable_reasons: unavailable.map((operation) => operation?.unavailable_reason || 'Операция недоступна.'),
        min_documents: 1, max_documents: documentLimit,
      };
    })];
    const colors = { blue: '#8295ac', teal: '#7e9e9b', green: '#8fae8c', amber: '#ad987d', violet: '#968baa' };
    const icons = { search: 'search', summary: 'logic', package: 'links', spellcheck: 'spell', scan: 'all' };
    const known = entries.map((entry) => {
      const { id, draft } = entry;
      workflow.set(id, entry);
      return {
        id, name: modes[id]?.[0] || draft.title, description: draft.description, prompt: draft.instruction,
        outputFormat: '', color: colors[draft.color] || '#a4a7b2', icon: icons[draft.icon] || 'custom',
        isBuiltIn: Boolean(modes[id]), createdAt: stamp(), updatedAt: stamp(), jurisdiction: '', sources: '',
      };
    });
    scenarios = [...known, ...scenarios.filter(({ id }) => !workflow.has(id))];
    catalogIssue = '';
  } catch (error) {
    catalogIssue = error.message || 'Каталог сценариев недоступен. Обновите страницу.';
  }
  renderRail();
  renderChips();
  renderThread();
  if (library.open) renderLibrary();
}

function inputIssue() {
  const id = currentId();
  const spec = workflow.get(id);
  if (!spec) return catalogIssue;
  if (!spec.available) return spec.unavailable_reasons.join(' ') || 'Сценарий недоступен.';
  const text = editorInput.hidden ? '' : editorInput.value.trim();
  if (id === 'search' && !text) return 'Введите номер документа или вопрос.';
  if (id === 'search' && !documents.length && text.length > 400) return 'Для поиска по библиотеке сократите запрос до 400 символов.';
  if (id === 'consultation' && !documents.length && !modelAvailable) return modelIssue || 'Веб-поиск DeepSeek недоступен.';
  if (id === 'consultation' && !text) return 'Введите вопрос.';
  if (id === 'consultation' && !documents.length) {
    if (text.length > 1000 || text.includes('@')) return 'Введите публичный вопрос до 1000 символов без упоминаний @.';
  }
  const eligible = scope().filter(accepts);
  if (id === 'change_impact') {
    const roles = roleValues();
    if (new Set(roles).size !== 3 || !roles.every((value) => eligible.some(({ id }) => id === value))) {
      return 'Выберите три разных PDF по ролям.';
    }
    return '';
  }
  if (!(id === 'search' && !documents.length) && eligible.length < spec.min_documents) {
    return 'Прикрепите ' + formatsLabel(spec.draft.formats) + ' для этого сценария.';
  }
  for (const operation of spec.operations) {
    const count = eligible.filter(({ format }) => operation.formats.includes(format)).length;
    if (count > operation.max_documents) return 'Оставьте один PDF в области запуска. Можно выбрать его через @.';
    if (count < operation.min_documents && id !== 'search') return 'Для «' + operation.title + '» нужны ' + formatsLabel(operation.formats) + '.';
  }
  return '';
}

function sizeInput() {
  $('fresh').disabled = loading || busy;
  editorInput.style.height = 'auto';
  if (!editorInput.hidden) editorInput.style.height = Math.min(120, editorInput.scrollHeight) + 'px';
  const issue = inputIssue();
  $('scenario-issue').textContent = phase || issue;
  $('send').disabled = loading || busy || Boolean(issue);
  $('attach').disabled = loading || busy || !workflow.has(currentId());
  $('quick-scenario').disabled = loading || busy;
}

function renderOptions() {
  const container = $('scenario-options');
  container.replaceChildren();
  if (currentId() === 'summary') {
    const label = el('label', 'Формат сводки');
    const select = el('select');
    select.append(new Option('Обзор', 'overview'), new Option('Таблица поручений', 'tasks'));
    select.value = summaryFormat;
    select.onchange = () => {
      summaryFormat = select.value;
      $('scenario-hint').textContent = summaryHint();
    };
    select.disabled = busy || loading;
    label.append(select);
    container.append(label);
  } else if (currentId() === 'change_impact') {
    const pdfs = documents.filter(accepts);
    for (const [key, title] of impactRoles) {
      const label = el('label', title);
      const select = el('select');
      select.append(new Option('Выберите PDF', ''), ...pdfs.map((doc) => new Option(documentLabel(doc), doc.id)));
      select.value = impact[key] || '';
      select.disabled = loading || busy;
      select.onchange = () => { impact = { ...impact, [key]: select.value }; sizeInput(); };
      label.append(select);
      container.append(label);
    }
  }
}

function summaryHint() {
  if (summaryFormat !== 'tasks') return mode()[2];
  return modelAvailable
    ? 'Прикрепите PDF, DOCX или XLSX. После локального отбора подтвердите выдержки для таблицы DeepSeek.'
    : 'Прикрепите PDF, DOCX или XLSX. DeepSeek недоступен. Будут показаны локальные выдержки.';
}

function renderChips() {
  const [, label, hint, action] = mode();
  const id = currentId();
  const spec = workflow.get(id);
  $('scenario-title').textContent = currentScenario()?.name || modes.search[0];
  $('scenario-hint').textContent = id === 'summary' ? summaryHint() : hint || '';
  $('draft-label').textContent = label;
  $('draft-label').hidden = editorInput.hidden = !label;
  editorInput.placeholder = id === 'search' ? 'Например, №655 · $ сценарий · @ документ' : '';
  $('send').lastElementChild.textContent = action;
  $('attach').lastElementChild.textContent = spec?.draft.formats.length === 1 ? 'Прикрепить PDF' : 'Прикрепить файлы';
  renderOptions();
  renderFiles();
  sizeInput();
}

function renderFiles() {
  const box = $('chips');
  box.replaceChildren();
  const id = currentId();
  for (const doc of documents) {
    const row = el('div', undefined, 'chip');
    const name = documentLabel(doc);
    row.append(icon('clip'), el('span', (mentionIds.includes(doc.id) ? '@' : '') + name));
    const status = !accepts(doc) ? 'Будет пропущен · формат не поддерживается'
      : doc.reason || (doc.format === 'pdf' && ['package', 'change_impact'].includes(id)
        ? recognition.get(doc.id) || recognitionIssue || 'Уточняю состояние OCR…'
        : mentionIds.length && !mentionIds.includes(doc.id) ? 'Вне области запуска' : '');
    if (status) row.append(el('small', status));
    const close = button('×', () => {
      documents = documents.filter((item) => item.id !== doc.id);
      mentionIds = mentionIds.filter((value) => value !== doc.id);
      impact = Object.fromEntries(Object.entries(impact).filter(([, value]) => value !== doc.id));
      renderChips();
    });
    close.disabled = busy || loading;
    close.setAttribute('aria-label', 'Убрать — ' + name);
    row.append(close);
    box.append(row);
  }
  if (mentionIds.length) {
    const clear = button('Сбросить выбор @', () => { mentionIds = []; renderChips(); }, 'scope-reset');
    clear.disabled = busy || loading;
    box.append(clear);
  }
  for (const issue of attachmentIssues) box.append(el('p', issue, 'attachment-issue'));
}

async function refreshRecognition() {
  clearTimeout(recognitionTimer);
  const ids = documents.filter(({ format }) => format === 'pdf').map(({ id }) => id);
  if (!ids.length || !['package', 'change_impact'].includes(currentId())) return;
  try {
    const [libraryCards, status] = await Promise.all([loadLibrary(), loadRecognition()]);
    recognitionIssue = '';
    const cards = new Map(libraryCards.map((doc) => [doc.id, doc]));
    const active = ids.filter((id) => id === status.active_id || status.queued_ids.includes(id));
    for (const id of ids) {
      const card = cards.get(id);
      const reason = status.errors[id];
      const recognized = card?.indexed_pages.length;
      recognition.set(id, id === status.active_id ? 'Распознаю PDF…' : active.includes(id) ? 'В очереди на OCR'
        : reason ? 'Ошибка OCR · ' + reason
        : card?.ocr_status === 'indexed' ? 'OCR · страниц с текстом: ' + recognized + ' из ' + card.ocr_processed_pages + ' обработанных'
        : card?.ocr_status === 'no_text' ? 'OCR не нашёл текст' : 'OCR ещё не выполнен');
    }
    if (active.length) recognitionTimer = setTimeout(refreshRecognition, 1500);
  } catch {
    recognitionIssue = 'Состояние OCR недоступно';
  }
  renderFiles();
}

function documentLabel(doc) {
  const title = doc.title || doc.id;
  const filename = title.toLowerCase().endsWith('.' + doc.format) ? title : title + '.' + doc.format;
  const copies = documents.filter((item) => item.title === doc.title && item.format === doc.format);
  return copies.length > 1 ? filename + ' · ' + (copies.findIndex(({ id }) => id === doc.id) + 1) : filename;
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
  if (editorInput.hidden) return null;
  const end = editorInput.selectionStart;
  const match = /(?:^|\s)([$@])([^\s$@]*)$/u.exec(editorInput.value.slice(0, end));
  return match && { kind: match[1], query: match[2], start: end - match[1].length - match[2].length, end };
}

$('quick-scenario').onclick = () => {
  if (pickerMode === 'token') { hidePicker(); return; }
  showSuggestions({ kind: '$', query: '' });
  picker.querySelector('button')?.focus();
};

function showSuggestions(token) {
  const isScenario = token.kind === '$';
  const query = token.query.toLocaleLowerCase('ru');
  showPicker('token', isScenario ? 'Выбрать сценарий' : 'Упомянуть документ');
  const options = isScenario
    ? launchChoices()
    : documents.filter(accepts);
  for (const item of options.filter((item) => [item.name || item.title, workflow.get(item.id)?.draft.title]
    .some((label) => label?.toLocaleLowerCase('ru').includes(query)))) {
    const reason = isScenario && workflow.get(item.id)?.unavailable_reasons?.join(' ');
    picker.append(button(token.kind + (item.name || documentLabel(item)) + (reason ? ' · ' + reason : ''), () => {
      if (token.start != null) editorInput.setRangeText('', token.start, token.end, 'end');
      if (isScenario) selectScenario(item.id);
      else {
        mentionIds = [...new Set([...mentionIds, item.id])];
        hidePicker();
        renderChips();
      }
      focusComposer();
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
  hidePicker();
  loading = true;
  phase = 'Прикрепляю документы…';
  renderChips();
  attachmentIssues = [];
  try {
    for (const task of tasks.slice(0, available)) {
      try {
        const doc = await task.load();
        documents = [...documents.filter(({ id }) => id !== doc.id), doc];
        if (task.recognize && doc.version) await queueRecognition(doc.id);
      } catch (error) {
        attachmentIssues.push((task.name ? task.name + ' · ' : '') + error.message);
      }
    }
    for (const task of tasks.slice(available)) attachmentIssues.push(task.name + ' · пропущен, достигнут лимит в 20 файлов.');
  } finally {
    loading = false;
    phase = '';
    renderChips();
    refreshRecognition();
    focusComposer();
  }
}

$('attach').onclick = async () => {
  if (pickerMode === 'attach') { hidePicker(); return; }
  showPicker('attach', 'Прикрепить документ');
  const formats = workflow.get(currentId()).draft.formats;
  $('doc').accept = formats.map((format) => '.' + format).join(',');
  const fromDisk = button('Загрузить ' + formatsLabel(formats), () => $('doc').click());
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Найти ранее загруженный PDF';
  search.setAttribute('aria-label', search.placeholder);
  const matches = el('div');
  matches.append(el('p', 'Загружаю библиотеку…'));
  picker.append(fromDisk, search, matches);
  try {
    const library = await loadLibrary();
    if (!matches.isConnected || pickerMode !== 'attach') return;
    function find() {
      const query = search.value.trim().toLocaleLowerCase('ru');
      const found = library
        .filter((doc) => !documents.some(({ id }) => id === doc.id)
          && (doc.title || doc.id).toLocaleLowerCase('ru').includes(query))
        .slice(0, 20);
      matches.replaceChildren(...found.map((doc) => button(doc.title || doc.id, () => addDocuments([{
        name: doc.title || doc.id,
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
  if (!files.length) return;
  const formats = workflow.get(currentId()).draft.formats;
  addDocuments(files.map((file) => ({
    name: file.name,
    load: () => {
      if (!formats.includes(file.name.split('.').at(-1).toLowerCase())) {
        throw new Error('Файл пропущен. Для сценария подходят ' + formatsLabel(formats) + '.');
      }
      return upload(file);
    },
  })));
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
  if (event.key === 'Escape') { event.preventDefault(); hidePicker(); focusComposer(); return; }
  if (pickerMode !== 'token' || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
  event.preventDefault();
  const buttons = [...picker.querySelectorAll('button')];
  const next = buttons.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1);
  if (buttons[next]) buttons[next].focus(); else focusComposer();
};
document.addEventListener('pointerdown', (event) => {
  if (pickerMode && !picker.contains(event.target) && !$('composer').contains(event.target)) hidePicker();
});
$('composer').onsubmit = (event) => { event.preventDefault(); run(); };

function approveTransfer(preview, originalUrl) {
  const dialog = $('transfer-consent');
  $('transfer-preview').textContent = preview;
  const original = $('transfer-original');
  original.hidden = !originalUrl?.startsWith('/api/v1/scenarios/documents/');
  if (!original.hidden) original.href = originalUrl;
  dialog.returnValue = 'cancel';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'approve'), { once: true });
    dialog.showModal();
  });
}

function noteProgress(progress) {
  const phases = {
    extracting: 'Извлекаю текст', blocks: 'Проверяю блоки в DeepSeek',
    cross_check: 'Сверяю между блоками', local: 'Обрабатываю документы', queued: 'Ожидаю запуска',
  };
  phase = phases[progress?.phase] || 'Обрабатываю документы';
  if (progress?.total) phase += ' · ' + progress.completed + ' / ' + progress.total;
  sizeInput();
}

function addResult({ result, state }, scenario, request) {
  const text = result.markdown?.trim() || result.summary?.trim();
  if (!text) throw new Error('Ответ пуст. Нужна ручная сверка.');
  const documentNames = Object.fromEntries(documents.map((doc) => [doc.id, documentLabel(doc)]));
  addMessage(text, 'assistant', scenario?.name || 'Докозавр', scenario?.color, {
    result, request, runState: state, documentNames,
  });
}

async function sendExcerpt(sources, request) {
  if (busy || loading || !modelAvailable) return;
  const question = request.query ? '\n\nЗапрос: ' + request.query : '';
  const instructions = workflow.get(request.scenario_id)?.draft.instruction;
  const excerpts = sources.map(({ title, quote }) => '«' + title + '»\n' + quote).join('\n\n');
  busy = true;
  renderChips();
  try {
    const preview = 'Отправить в DeepSeek перечисленные выдержки и их идентификаторы?\n\n' + excerpts + question
      + (instructions ? '\n\nИнструкция сценария: ' + instructions : '');
    if (!await approveTransfer(preview)) return;
    noteProgress();
    const next = { ...request, permissions: { allow_model: true, excerpt_ids: sources.map(({ id }) => id) } };
    addResult(await runScenario(next, noteProgress), { name: 'DeepSeek' }, next);
  } catch (error) {
    addMessage(error.message, 'assistant', 'DeepSeek');
  } finally {
    busy = false;
    phase = '';
    renderChips();
  }
}

function attachSearchResult(card, query) {
  if (busy || loading) return;
  const { id } = card;
  selectScenario('search');
  editorInput.value = query;
  if (documents.some((doc) => doc.id === id)) { sizeInput(); focusComposer(); return; }
  addDocuments([{ name: card.title, load: () => getDocument(id), recognize: card.ocr_status === 'not_indexed' }]);
}

async function run() {
  if (clearingChat || busy || loading || inputIssue()) return;
  const text = editorInput.hidden ? '' : editorInput.value.trim();
  const scenario = currentScenario();
  const id = currentId();
  if (/(?:^|\s)[$@][\p{L}\d_-]*(?:\s|$)/u.test(text)) {
    notice('Выберите сценарий через $ или документ через @ из подсказок.');
    return;
  }
  hidePicker();
  busy = true;
  renderChips();
  try {
    if (id === 'search' && !documents.length) {
      noteProgress();
      const reply = await searchLibrary(text, false);
      editorInput.value = '';
      addMessage(text, 'user', scenario.name, scenario.color);
      addMessage(reply.message, 'assistant', scenario.name, scenario.color, { libraryResult: { ...reply, query: text } });
      return;
    }

    const spec = workflow.get(id);
    const document_ids = documents.map(({ id }) => id);
    const selected = scope();
    const eligible = selected.filter(accepts);
    const scopedIds = new Set(selected.map(({ id }) => id));
    if (id !== 'spelling') {
      await waitForRecognition(eligible.filter(({ format }) => format === 'pdf').map(({ id }) => id), () => {
        phase = 'Распознаю PDF…';
        sizeInput();
      });
    }
    const refreshed = await freshDocuments(document_ids);
    documents = refreshed;
    const scoped = refreshed.filter(({ id }) => scopedIds.has(id));
    const permissions = {};
    let query = id === 'summary' && summaryFormat === 'tasks' ? [tasksPrompt, text].filter(Boolean).join('\n\n') : text;
    if (id === 'search' && /^\d[\p{L}\d/-]*$/u.test(query) && !/^\d{4}-\d{2}-\d{2}$/.test(query)) query = '№' + query;
    if (query.length > 4000) throw new Error('Сократите запрос с учётом настроек выбранного сценария до 4000 символов.');
    if (spec.operations.some((operation) => operation.id === 'full_ai')) {
      const pdf = scoped.find(({ format }) => format === 'pdf');
      if (!pdf?.version) throw new Error(pdf?.reason || 'Версия PDF недоступна.');
      const preview = 'DeepSeek получит весь доступный извлечённый текст PDF «' + documentLabel(pdf)
        + '», номера страниц и идентификаторы фрагментов.\n\nВерсия: ' + pdf.version
        + (query ? '\n\nЗапрос: ' + query : '') + (spec.draft.instruction ? '\n\nИнструкция сценария: ' + spec.draft.instruction : '');
      if (!await approveTransfer(preview, pdf.original_url)) return;
      permissions.allow_model = true;
      permissions.full_text = { document_id: pdf.id, version: pdf.version, approved: true };
    }
    if (id === 'consultation' && !scoped.length) {
      if (!await approveTransfer('В веб-поиск DeepSeek уйдёт этот публичный вопрос:\n\n' + text)) return;
      permissions.allow_web = true;
    }
    const request = {
      scenario_id: id, query, document_ids, mention_ids: id === 'change_impact' ? [] : mentionIds, permissions,
      versions: Object.fromEntries(scoped.filter(({ version }) => version).map((doc) => [doc.id, doc.version])),
      ...(permissions.allow_web && { public_query: text }),
      ...(id === 'change_impact' && { change_impact: impact }),
    };
    if (!editorInput.hidden) editorInput.value = '';
    const attachments = id === 'change_impact' ? impactRoles.map(([key, title]) =>
      title + ' · ' + documentLabel(scoped.find((doc) => doc.id === impact[key])))
      : scoped.map((doc) => documentLabel(doc));
    const title = scenario.name + (id === 'summary' && summaryFormat === 'tasks' ? ' · Таблица поручений' : '');
    addMessage([text, ...attachments].filter(Boolean).join('\n'), 'user', title, scenario.color);
    noteProgress();
    addResult(await runScenario(request, noteProgress), scenario, request);
  } catch (error) {
    addMessage(error.message, 'assistant', 'Докозавр', scenario?.color);
  } finally {
    phase = '';
    busy = false;
    renderChips();
    refreshRecognition();
  }
}

renderRail();
renderThread();
renderChips();
loadWorkflow();
