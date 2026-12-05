import { getDocument, loadCatalog, loadLibrary, queueRecognition, upload } from "./dokozavr-api.js";
import { $, el, button, icon, reduced } from "./dokozavr-dom.js";
import { copyOf, defaults, download, modelKey, packet, readScenarioPresets, stamp, uid } from "./dokozavr-presets.js";
import { createChatHistory } from "./dokozavr-history.js";
import { createMessageView } from "./dokozavr-messages.js";
import { createScenarioLibrary } from "./dokozavr-library.js";
import { createRequests } from "./dokozavr-requests.js";

let { scenarios, startupIssue } = readScenarioPresets();
function commit(next){try{localStorage.setItem(modelKey,JSON.stringify(packet(next)));scenarios=next;if(library.open)renderLibrary();renderRail();renderChips();return true}catch{notice('Не удалось сохранить сценарии в хранилище браузера.');return false}}
let selected=null, documents=[], mentionIds=[], impact={}, loading=false, busy=false, closeTimer,toastTimer, menuId=null;
function notice(message){const target=$('sheet').open?$('sheetNotice'):library.open?$('libraryNotice'):$('toast');target.textContent=message;clearTimeout(toastTimer);toastTimer=setTimeout(()=>target.textContent='',5500)}
document.querySelectorAll('[data-icon]').forEach(n=>n.prepend(icon(n.dataset.icon)));
function expand(on){clearTimeout(closeTimer);$('rail').classList.toggle('open',on);$('railToggle').setAttribute('aria-expanded',on)}
function later(){clearTimeout(closeTimer);closeTimer=setTimeout(()=>{if(!library.open&&!menuId&&!$('sheet').open&&!$('rail').matches(':hover')&&!$('rail').contains(document.activeElement?.matches(':focus-visible')?document.activeElement:null))expand(false)},250)}
$('rail').onpointerenter=e=>{if(e.pointerType==='mouse')expand(true)};
$('rail').onpointerleave=later;
$('rail').onfocusin=e=>{if(e.target.matches(':focus-visible'))expand(true)};
$('rail').onfocusout=later;
$('railToggle').onclick=()=>expand(!$('rail').classList.contains('open'));
function renderRail(){const rows=scenarios.filter(s=>!isDisconnected(s.id)).map(s=>{const row=el('div',undefined,'row');row.classList.toggle('selected',s.id===selected);row.style.setProperty('--accent',s.color);const main=button('',()=>{selectScenario(s.id);$('draft').focus()},'scenario');main.title=s.name;main.setAttribute('aria-label',s.name);main.setAttribute('aria-pressed',selected===s.id);main.append(icon(s.icon),el('span',s.name));const more=button('···',e=>showMenu(s,e.currentTarget),'more');more.setAttribute('aria-label','Настройки — '+s.name);row.append(main,more);return row});$('scenarios').replaceChildren(...rows)}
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


let phase = '';
const renderMessage = createMessageView({ sendExcerpt: (source, request) => sendExcerpt(source, request) });
const { addMessage, renderThread, toggleHistory, isChangingRoom, recentChatContext } = createChatHistory({
  uid,
  renderMessage,
  isBusy: () => busy || loading,
  notice,
  reportStartupIssue: (message) => { startupIssue = message; },
  beforeNewChat: () => { hideMenu(); expand(false); },
  readDraft: () => ({ text: $('draft').value, documents, mentionIds, impact, selected }),
  restoreDraft(saved) {
    $('draft').value = saved?.text || '';
    documents = saved?.documents ?? [];
    mentionIds = saved?.mentionIds ?? [];
    impact = saved?.impact ?? {};
    hidePicker();
    selected = isDisconnected(saved?.selected) ? null : saved?.selected || null;
  },
  onRoomChanged() {
    renderRail();
    renderChips();
    $('draft').focus();
  },
});

const editorInput = $('draft');
const picker = $('composer-picker');
const documentLimit = 20;
const workflow = new Map();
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
    ? scenarios.filter(({ id }) => !isDisconnected(id))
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

const { run, sendExcerpt } = createRequests({
  addMessage,
  recentChatContext,
  notice,
  workflow,
  isUnavailable: () => busy || loading || isChangingRoom(),
  setBusy(value) {
    busy = value;
    if (!busy) phase = '';
    renderChips();
  },
  setPhase(value) {
    phase = value;
    renderChips();
  },
  readComposer: () => ({
    text: editorInput.value.trim(), scenario: currentScenario(), selected, documents, mentionIds, impact,
  }),
  clearText: () => { editorInput.value = ''; },
  documentLabel,
  hidePicker,
  chooseRoles,
  replaceDocuments: (fresh) => { documents = fresh; },
});

const library = $('library');
const { renderLibrary, isDisconnected, editor } = createScenarioLibrary({
  actions,
  closeSheet,
  commit,
  getScenarios: () => scenarios,
  getSelected: () => selected,
  clearSelection: () => { selected = null; },
  hideMenu,
  notice,
  openSheet,
  renderChips,
  renderRail,
  toggleHistory,
});

renderRail();
renderThread();
renderChips();
loadWorkflow();
