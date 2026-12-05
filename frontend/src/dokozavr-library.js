import { $, el, button, icon, reduced } from "./dokozavr-dom.js";
import { copyOf, defaults, download, hex, stamp, uid, validate } from "./dokozavr-presets.js";

export function createScenarioLibrary({
  actions, closeSheet, commit, getScenarios, getSelected, clearSelection, hideMenu, notice,
  openSheet, renderChips, renderRail, toggleHistory,
}) {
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
   preview();const controls=actions(create?'Создать сценарий':'Сохранить',()=>{});controls.lastChild.onclick=null;controls.lastChild.type='submit';form.append(controls);form.onsubmit=e=>{e.preventDefault();for(const i of [name,prompt]){if(!i.value.trim()){i.setCustomValidity('Заполните это поле.');i.reportValidity();return}}draft.name=draft.name.trim();draft.updatedAt=stamp();if(commit(create?[...getScenarios(),draft]:getScenarios().map(x=>x.id===draft.id?draft:x)))closeSheet()};(colorFocus?custom:name).focus()}
  $('create').onclick=()=>editor();
  $('exp').onclick=()=>{openSheet('Экспорт сценариев',$('exp'));const choices=[],box=$('sheetBody'),all=el('input');all.type='checkbox';all.checked=true;const label=el('label','Выбрать все','choice');label.prepend(all);box.append(label);all.onchange=()=>choices.forEach(([c])=>c.checked=all.checked);
   for(const s of getScenarios()){const l=el('label',s.name,'choice'),c=el('input');c.type='checkbox';c.checked=true;c.onchange=()=>{all.checked=choices.every(([i])=>i.checked);all.indeterminate=!all.checked&&choices.some(([i])=>i.checked)};l.prepend(c);box.append(l);choices.push([c,s])}
   box.append(actions('Экспортировать',()=>{const list=choices.filter(([c])=>c.checked).map(([,s])=>s);if(!list.length)return notice('Выберите хотя бы один сценарий.');download(list);closeSheet()}))};
  $('imp').onclick=()=>{openSheet('Импорт сценариев',$('imp'));const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;const zone=button('Выберите JSON-файл или перетащите его сюда',()=>file.click(),'dropzone');$('sheetBody').append(zone,file);
   async function read(f){try{if(!f||f.size>8*1024*1024)throw Error('Выберите JSON-файл размером до 8 МБ.');const raw=await f.text();let data;try{data=JSON.parse(raw.replace(/^\uFEFF/,''))}catch{throw Error('Файл содержит некорректный JSON.')}const items=validate(data);if(zone.isConnected&&$('sheet').open)review(items)}catch(err){notice(err.message)}}
   file.onchange=()=>read(file.files[0]);zone.ondragover=e=>{e.preventDefault();zone.classList.add('over')};zone.ondragleave=()=>zone.classList.remove('over');zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');read(e.dataTransfer.files[0])}};
  function review(items){const box=$('sheetBody');box.replaceChildren(el('p','Найдено сценариев: '+items.length));const note=el('p','','error');note.id='sheetNotice';note.setAttribute('role','status');box.append(note);
   const choices=items.map(s=>{const row=el('div',undefined,'importItem'),title=el('strong',s.name);title.style.color=s.color;row.append(title,el('p',s.prompt));const conflict=getScenarios().some(x=>x.id===s.id);const select=el('select');if(conflict){row.append(el('p','Совпадает идентификатор существующего сценария.'));for(const [v,t] of [['skip','Пропустить'],['copy','Создать копию'],['replace','Заменить существующий']])select.add(new Option(t,v));select.setAttribute('aria-label','Конфликт — '+s.name);row.append(select)}box.append(row);return {s,select,conflict}});
   box.append(actions('Импортировать',()=>{const next=[...getScenarios()];for(const {s,select,conflict} of choices){if(!conflict)next.push({...s,isBuiltIn:false});else if(select.value==='copy')next.push(copyOf(s));else if(select.value==='replace'){const idx=next.findIndex(x=>x.id===s.id);next[idx]={...s,isBuiltIn:!!defaults(s.id),updatedAt:stamp()}}}if(commit(next))closeSheet()}))}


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
    if (disconnected.has(getSelected())) clearSelection();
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
      const group = getScenarios().filter(s => s.isBuiltIn === builtIn);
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
  return { renderLibrary, isDisconnected: (id) => disconnected.has(id), editor };
}
