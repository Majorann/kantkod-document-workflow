import { $, el, button, icon, reduced } from "./dokozavr-dom.js";
import { modelKey, packet, readScenarioPresets, uid } from "./dokozavr-presets.js";
import { createChatHistory } from "./dokozavr-history.js";
import { createMessageView } from "./dokozavr-messages.js";
import { createScenarioLibrary } from "./dokozavr-library.js";
import { createComposer } from "./dokozavr-composer.js";
import { createDocumentChecks } from "./dokozavr-checks.js";
import { openDocumentDraft } from "./document-draft-entry.js";

let { scenarios, startupIssue } = readScenarioPresets();
const workflow = new Map();
const library = $('library');
let closeTimer, toastTimer;

function commit(next) {
  try {
    localStorage.setItem(modelKey, JSON.stringify(packet(next.filter(({ id }) => !workflow.has(id)))));
  } catch {
    notice('Не удалось сохранить сценарии в хранилище браузера.');
    return false;
  }
  scenarios = next;
  if (library.open) renderLibrary();
  renderRail();
  composer.renderChips();
  return true;
}

function notice(message){const target=$('sheet').open?$('sheetNotice'):library.open?$('libraryNotice'):$('toast');target.textContent=message;clearTimeout(toastTimer);toastTimer=setTimeout(()=>target.textContent='',5500)}
document.querySelectorAll('[data-icon]').forEach(n=>n.prepend(icon(n.dataset.icon)));
function expand(on){clearTimeout(closeTimer);$('rail').classList.toggle('open',on);$('railToggle').setAttribute('aria-expanded',on)}
function later(){clearTimeout(closeTimer);closeTimer=setTimeout(()=>{if(!railDrag&&!library.open&&!$('sheet').open&&!$('rail').matches(':hover')&&!$('rail').contains(document.activeElement?.matches(':focus-visible')?document.activeElement:null))expand(false)},250)}
$('rail').onpointerenter=e=>{if(e.pointerType==='mouse')expand(true)};
$('rail').onpointerleave=later;
$('rail').onfocusin=e=>{if(e.target.matches(':focus-visible'))expand(true)};
$('rail').onfocusout=later;
$('railToggle').onclick=()=>expand(!$('rail').classList.contains('open'));
const railOrderKey='dokozavr.scenario-order.v1';
let railDrag=null, railOrder=[];
try { const saved=JSON.parse(localStorage.getItem(railOrderKey)||'[]'); if(Array.isArray(saved)) railOrder=[...new Set(saved.filter(id=>typeof id==='string'))]; } catch {}
function orderedRailChoices() {
  const positions = new Map(railOrder.map((id, index) => [id, index]));
  return composer.launchChoices().sort((a, b) => (positions.get(a.id) ?? Infinity) - (positions.get(b.id) ?? Infinity));
}

function saveRailOrder(ids) {
  const visible = new Set(ids);
  railOrder = [...ids, ...railOrder.filter((id) => !visible.has(id))];
  try {
    localStorage.setItem(railOrderKey, JSON.stringify(railOrder));
  } catch {
    notice('Не удалось сохранить порядок сценариев.');
  }
}

const scenarioRail = $('scenarios');

scenarioRail.onpointermove = (event) => {
  if (railDrag?.pointerId !== event.pointerId) return;
  const { row, startX, startY } = railDrag;
  const distance = Math.hypot(event.clientX - startX, event.clientY - startY);
  if (!railDrag.moved && distance <= 4) return;
  railDrag.moved = true;
  row.style.setProperty('--drag-intensity', Math.min(distance / 180, 1).toFixed(3));
  row.classList.add('reordering');
  const siblings = [...scenarioRail.children].filter((item) => item !== row);
  const next = siblings.find((item) => {
    const { top, height } = item.getBoundingClientRect();
    return event.clientY < top + height / 2;
  }) ?? null;
  if (row.nextElementSibling === next) return;
  const positions = new Map(siblings.map((item) => [item, item.getBoundingClientRect().top]));
  scenarioRail.insertBefore(row, next);
  if (reduced()) return;
  for (const item of siblings) {
    const offset = positions.get(item) - item.getBoundingClientRect().top;
    if (!offset) continue;
    item.getAnimations().forEach((animation) => animation.cancel());
    item.animate([{ transform: `translateY(${offset}px)` }, { transform: 'translateY(0)' }], {
      duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)',
    });
  }
};

function finishRailDrag(event) {
  if (railDrag?.pointerId !== event.pointerId) return;
  const { moved, row } = railDrag;
  railDrag = null;
  row.classList.remove('reordering');
  row.style.removeProperty('--drag-intensity');
  if (event.type === 'pointercancel') renderRail();
  else if (moved) saveRailOrder([...scenarioRail.children].map((item) => item.dataset.id));
  later();
}

scenarioRail.onpointerup = finishRailDrag;
scenarioRail.onpointercancel = finishRailDrag;

function renderRail() {
  const choices = orderedRailChoices();
  const rows = choices.map((scenario) => {
    const row = el('div', undefined, 'row');
    row.dataset.id = scenario.id;
    row.classList.toggle('selected', composer.selected() === scenario.id);
    row.style.setProperty('--accent', scenario.color);
    const launch = button('', () => {
      composer.selectScenario(scenario.id);
      composer.focus();
    }, 'scenario');
    const reason = workflow.get(scenario.id).unavailable_reasons?.join(' ');
    launch.title = reason ? scenario.name + ' · ' + reason : scenario.name;
    launch.setAttribute('aria-label', scenario.name);
    launch.setAttribute('aria-pressed', composer.selected() === scenario.id);
    launch.append(icon(scenario.icon), el('span', scenario.name));

    const grip = button('', null, 'scenario-grip');
    grip.title = 'Перетащите для изменения порядка';
    grip.setAttribute('aria-label', 'Переместить сценарий «' + scenario.name + '»');
    grip.onkeydown = (event) => {
      if (!['ArrowUp', 'ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      const ids = orderedRailChoices().map(({ id }) => id);
      const index = ids.indexOf(scenario.id);
      const next = index + (event.key === 'ArrowUp' ? -1 : 1);
      if (index < 0 || next < 0 || next >= ids.length) return;
      [ids[index], ids[next]] = [ids[next], ids[index]];
      saveRailOrder(ids);
      renderRail();
      scenarioRail.querySelectorAll('.scenario-grip')[next]?.focus();
    };
    grip.onpointerdown = (event) => {
      if (!$('rail').classList.contains('open') || event.button !== 0) return;
      event.preventDefault();
      clearTimeout(closeTimer);
      railDrag = { row, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, moved: false };
      scenarioRail.setPointerCapture(event.pointerId);
    };
    row.append(launch, grip);
    return row;
  });
  scenarioRail.replaceChildren(...rows);
}

let origin,anim,closing=false;
function openSheet(title,from,details=false){origin=from||document.activeElement;closing=false;expand(true);$('sheet').dataset.details=String(details);$('dismiss').hidden=details;$('sheetTitle').textContent=title;$('sheetBody').replaceChildren();const msg=el('p','','error');msg.id='sheetNotice';msg.setAttribute('role','status');$('sheetBody').append(msg);if(!$('sheet').open)$('sheet').showModal();requestAnimationFrame(()=>morph(false))}
function morph(back){const sheet=$('sheet');anim?.cancel();const r=sheet.getBoundingClientRect(),a=(origin?.isConnected?origin:$('libraryButton')).getBoundingClientRect();const start={transform:'translate('+(a.left+Math.min(a.width,44)/2-r.left-r.width/2)+'px,'+(a.top+a.height/2-r.top-r.height/2)+'px) scale('+Math.min(1,36/r.width)+','+Math.min(1,36/r.height)+')',borderRadius:'50%',opacity:.5},end={transform:'none',borderRadius:'24px',opacity:1};const duration=reduced()?0:405;for(const content of [sheet.querySelector('header'),$('sheetBody')]){content.getAnimations().forEach(animation=>animation.cancel());content.animate(back?[{opacity:1,offset:0},{opacity:0,offset:.2},{opacity:0,offset:1}]:[{opacity:0,offset:0},{opacity:0,offset:.45},{opacity:1,offset:1}],{duration,easing:'linear'})}anim=sheet.animate(back?[{...end,offset:0,easing:'linear'},{...end,offset:.2,easing:'cubic-bezier(.22,1,.36,1)'},{...start,offset:1}]:[{...start,easing:'cubic-bezier(.22,1,.36,1)'},end],{duration});return anim}
function closeSheet(){if(closing||!$('sheet').open)return;closing=true;morph(true).onfinish=()=>{$('sheet').close();closing=false;origin?.isConnected&&origin.focus();later()}}
$('dismiss').onclick=closeSheet;$('sheet').oncancel=e=>{e.preventDefault();closeSheet()};
$('sheet').onclick=e=>{if($('sheet').dataset.details!=='true'||e.target!==$('sheet'))return;const r=$('sheet').getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)closeSheet()};
function actions(label,fn){const box=el('div',undefined,'actions');box.append(button('Отмена',closeSheet,'action'),button(label,fn,'action primary'));return box}
let gesture=null;
function unlock(){if($('splash').inert)return;try{sessionStorage.setItem('dokozavr.entered','1')}catch{}$('splash').inert=true;$('splash').classList.remove('dragging');$('splash').classList.add('opening');setTimeout(()=>{if(!$('splash').inert)return;$('splash').hidden=true;$('work').inert=false;composer.focus();if(startupIssue)notice(startupIssue)},reduced()?0:700)}
$('enter').onclick=unlock;$('splash').onpointerdown=e=>{gesture=e.clientY};$('splash').onpointermove=e=>{if(gesture===null)return;const d=gesture-e.clientY;if(d>4){$('splash').classList.add('dragging');$('splash').style.setProperty('--drag-y',-Math.min(d,innerHeight*.45)+'px')}};
window.addEventListener('pointerup',e=>{if(gesture!==null&&gesture-e.clientY>42)unlock();gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')});
$('splash').onpointercancel=()=>{gesture=null;$('splash').classList.remove('dragging');$('splash').style.removeProperty('--drag-y')};
$('home').onclick=()=>{expand(false);$('work').inert=true;$('splash').hidden=false;$('splash').inert=false;requestAnimationFrame(()=>$('splash').classList.remove('opening'));$('enter').focus()};
document.addEventListener('keydown',e=>{if(!$('splash').inert&&!e.ctrlKey&&!e.metaKey&&!e.altKey&&e.key!=='Tab'){e.preventDefault();unlock();return}if(e.key==='Escape'&&!$('sheet').open&&!library.open){if($('history').classList.contains('open'))toggleHistory(false);expand(false)}});
document.addEventListener('pointerdown',e=>{if(library.open)return;if(!e.target.closest('#history')&&$('history').classList.contains('open'))toggleHistory(false);if(!e.target.closest('#rail,#sheet')&&!$('sheet').open)expand(false)});

const renderMessage = createMessageView({
  canUseModel: () => composer.canUseModel(),
  sendExcerpt: (sources, request) => composer.sendExcerpt(sources, request),
  attachSearchResult: (card, query) => composer.attachSearchResult(card, query),
  openDocumentDraft,
});
const { addMessage, updateCheck, pendingChecks, readCheck, renderThread, toggleHistory, isChangingRoom, latestAssistantMessage, recentChatContext } = createChatHistory({
  uid, renderMessage, notice,
  isBusy: () => composer.isBusy(),
  reportStartupIssue: (message) => { startupIssue = message; },
  beforeNewChat: () => expand(false),
  readDraft: () => composer.readDraft(),
  restoreDraft: (saved) => composer.restoreDraft(saved),
  onRoomChanged() {
    renderRail();
    composer.renderChips();
    composer.refreshRecognition();
    composer.focus();
  },
});
const { queueChecks, resumeChecks } = createDocumentChecks({ addMessage, updateCheck, pendingChecks, readCheck });
const { renderLibrary, isDisconnected } = createScenarioLibrary({
  actions, closeSheet, commit, getScenarios: () => scenarios, getSelected: () => composer.selected(),
  clearSelection: () => composer.clearSelection(), getOrigin: () => origin, notice, openSheet,
  renderChips: () => composer.renderChips(), renderRail, toggleHistory, workflow,
  loadWorkflow: () => composer.loadWorkflow(),
  scenarioLabel: (id) => composer.scenarioLabel(id),
  selectScenario: (id) => composer.selectScenario(id),
});
const composer = createComposer({
  workflow, addMessage, latestAssistantMessage, recentChatContext, getScenarios: () => scenarios, setScenarios: (next) => { scenarios = next; },
  isDisconnected, isChangingRoom, notice, renderRail, renderLibrary, renderThread, queueChecks,
});

renderRail();
renderThread();
composer.renderChips();
try {
  if (sessionStorage.getItem('dokozavr.entered') === '1') {
    $('splash').hidden = true;
    $('splash').inert = true;
    $('work').inert = false;
  }
} catch {}
composer.loadWorkflow();
resumeChecks();

$('create-document').onclick = () => composer.createDocument($('create-document'));
function openDraftDeepLink() {
  if (location.hash !== '#create-document') return;
  history.replaceState(history.state, '', location.pathname + location.search);
  if (!$('splash').inert) unlock();
  openDocumentDraft([], $('create-document'));
}
window.addEventListener('hashchange', openDraftDeepLink);
openDraftDeepLink();
