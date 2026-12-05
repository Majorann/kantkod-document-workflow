import { $, el, button, icon, reduced } from "./dokozavr-dom.js";
import { copyOf, defaults, download, hex, stamp, validate } from "./dokozavr-presets.js";
import { loadCatalog, saveScenario, updateScenario } from "./dokozavr-api.js";

export function createScenarioLibrary({
  actions, closeSheet, commit, getScenarios, getSelected, clearSelection, getOrigin, notice,
  openSheet, renderChips, renderRail, toggleHistory, workflow, loadWorkflow, scenarioLabel, selectScenario,
}) {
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
   preview();const controls=actions('Сохранить настройки',()=>{});controls.lastChild.onclick=null;controls.lastChild.type='submit';form.append(controls);form.onsubmit=e=>{e.preventDefault();for(const i of [name,prompt]){if(!i.value.trim()){i.setCustomValidity('Заполните это поле.');i.reportValidity();return}}draft.name=draft.name.trim();draft.updatedAt=stamp();if(commit(getScenarios().map(x=>x.id===draft.id?draft:x)))closeSheet()};name.focus();
   if (workflow.has('summary')) form.append(button('Перенести в сценарий сервера', () => migrateScenario(draft), 'action'));
  }

  function migrateScenario(preset) {
    openSheet('Перенос настроек сценария', getOrigin());
    const form = el('form', undefined, 'fields');
    const label = el('label', 'Серверная операция');
    const select = el('select');
    const options = ['summary', 'search', 'full_ai'].filter((id) => workflow.get(id)?.available);
    select.append(...options.map((id) => new Option(scenarioLabel(id), id)));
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
  $('exp').onclick=()=>{openSheet('Экспорт сценариев',$('exp'),true);const choices=[],box=$('sheetBody'),all=el('input');all.type='checkbox';all.checked=true;const label=el('label','Выбрать все','choice');label.prepend(all);box.append(label);all.onchange=()=>choices.forEach(([c])=>c.checked=all.checked);
   for(const s of getScenarios().filter(({ id }) => !workflow.has(id))){const l=el('label',s.name,'choice'),c=el('input');c.type='checkbox';c.checked=true;c.onchange=()=>{all.checked=choices.every(([i])=>i.checked);all.indeterminate=!all.checked&&choices.some(([i])=>i.checked)};l.prepend(c);box.append(l);choices.push([c,s])}
   box.append(actions('Экспортировать',()=>{const list=choices.filter(([c])=>c.checked).map(([,s])=>s);if(!list.length)return notice('Выберите хотя бы один сценарий.');download(list);closeSheet()}))};
  $('imp').onclick=()=>{openSheet('Импорт сценариев',$('imp'),true);const file=el('input');file.type='file';file.accept='.json,application/json';file.hidden=true;const zone=button('Выберите JSON-файл или перетащите его сюда',()=>file.click(),'dropzone');$('sheetBody').append(zone,file);
   async function read(f){try{if(!f||f.size>8*1024*1024)throw Error('Выберите JSON-файл размером до 8 МБ.');const raw=await f.text();let data;try{data=JSON.parse(raw.replace(/^\uFEFF/,''))}catch{throw Error('Файл содержит некорректный JSON.')}const items=validate(data);if(zone.isConnected&&$('sheet').open)review(items)}catch(err){notice(err.message)}}
   file.onchange=()=>read(file.files[0]);zone.ondragover=e=>{e.preventDefault();zone.classList.add('over')};zone.ondragleave=()=>zone.classList.remove('over');zone.ondrop=e=>{e.preventDefault();zone.classList.remove('over');read(e.dataTransfer.files[0])}};
  function review(items){const box=$('sheetBody');box.replaceChildren(el('p','Найдено сценариев: '+items.length));const note=el('p','','error');note.id='sheetNotice';note.setAttribute('role','status');box.append(note);
   const choices=items.map(s=>{const row=el('div',undefined,'importItem'),title=el('strong',s.name);title.style.color=s.color;row.append(title,el('p',s.prompt));const conflict=getScenarios().some(x=>x.id===s.id);const select=el('select');if(conflict){row.append(el('p','Совпадает идентификатор существующего сценария.'));for(const [v,t] of [['skip','Пропустить'],['copy','Создать копию'],['replace','Заменить существующий']])select.add(new Option(t,v));select.setAttribute('aria-label','Конфликт — '+s.name);row.append(select)}box.append(row);return {s,select,conflict}});
   box.append(actions('Импортировать',()=>{const next=[...getScenarios()];for(const {s,select,conflict} of choices){if(!conflict)next.push({...s,isBuiltIn:false});else if(select.value==='copy')next.push(copyOf(s));else if(select.value==='replace'&&!workflow.has(s.id)){const idx=next.findIndex(x=>x.id===s.id);next[idx]={...s,isBuiltIn:!!defaults(s.id),updatedAt:stamp()}}}if(commit(next))closeSheet()}))}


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
  // Описание фиксированной реализации операций; это не редактируемый промпт модели.
  const operationRules = {
    consultation: 'Ищет ответ в прикреплённых документах. Поиск по открытым интернет-источникам доступен по отдельному разрешению; ответ сопровождается источниками.',
    search: 'Ищет по прикреплённым файлам или локальной библиотеке. После подтверждения публичного запроса ИИ Ассистент сам решает, нужны ли открытые источники.',
    summary: 'Отбирает фрагменты по выбранным темам и запросу, формирует сводку с источниками. При разрешённом использовании модели проверяет цитаты по исходным фрагментам; покрытие ограничено отобранным текстом.',
    package: 'Локально проверяет связи и реквизиты документов, приложения и расхождения сроков. При недостаточных или неоднозначных основаниях выводит причину для ручной сверки.',
    change_impact: 'Сопоставляет срок в прежней и новой редакциях со сроком в инструкции. При неоднозначном выборе положения или недостаточных основаниях предлагает ручную сверку.',
    spelling: 'Локально проверяет текст PDF по словарю. Для сканов использует сохранённый OCR и предлагает сверить замечания с оригиналом.',
    full_ai: 'Проверяет доступный текст PDF по выбранным категориям внутри блоков и между блоками. Для передачи текста модели требуется подтверждение версии файла. Для каждого PDF выводятся отдельный результат, охват и источники.',
  };
  function rulesText(operations) {
    return 'Краткое описание реализации; внутренние инструкции модели и программные проверки могут содержать дополнительные детали.\n\n' + operations.map(({id}) => operationRules[id] || 'Описание встроенных правил этой операции недоступно.').join('\n\n');
  }
  function scenarioDetails(s, from) {
    const live = workflow.get(s.id);
    if (!live) { editor(s); return; }
    const draft = live.draft;
    openSheet(s.name, from, true);
    const box = $('sheetBody');
    const detail = (title, value) => {
      const section = el('div', undefined, 'scenario-detail');
      section.append(el('strong', title), el('p', value || 'Не указано'));
      box.append(section);
    };
    detail('Описание', draft.description);
    detail('Встроенные правила работы', rulesText(draft.operations));
    detail('Дополнительная инструкция', draft.instruction || 'Не задана');
    detail('Форматы документов', draft.formats?.join(', '));
    detail('Операции', live.operations?.map(operation => operation?.title).filter(Boolean).join(', ') || draft.operations?.map(operation => operation.id).join(', '));
    detail('Доступность', live.available ? 'Доступен' : live.unavailable_reasons.join(' '));
    const controls = el('div', undefined, 'actions');
    controls.append(button('Редактировать', () => editLiveScenario(s), 'action'));
    if (live.available) controls.append(button('Использовать', () => {
      closeSheet();
      setTimeout(() => { closeLibrary(); selectScenario(s.id); }, reduced() ? 0 : 420);
    }, 'action primary'));
    box.append(controls);
  }
  function editLiveScenario(s) {
    const live = workflow.get(s.id), source = live.draft;
    const builtin = s.isBuiltIn;
    openSheet(builtin ? 'Редактировать копию сценария' : 'Редактировать сценарий', getOrigin());
    const form = el('form', undefined, 'fields');
    const rules = el('div', undefined, 'scenario-detail');
    rules.append(el('strong', 'Встроенные правила работы'), el('p', rulesText(source.operations)));
    form.append(rules);
    const field = (label, value, multiline, maxLength) => {
      const wrapper = el('label', label), input = el(multiline ? 'textarea' : 'input');
      input.value = value || ''; input.maxLength = maxLength; wrapper.append(input); form.append(wrapper); return input;
    };
    const title = field('Название', builtin ? source.title.slice(0, 92) + ' (копия)' : source.title, false, 100);
    const description = field('Описание', source.description, true, 500);
    const instruction = field('Дополнительная инструкция', source.instruction, true, 1800);
    title.required = true;
    const controls = actions('Сохранить', () => {}), submit = controls.lastChild;
    submit.onclick = null; submit.type = 'submit'; form.append(controls); $('sheetBody').append(form);
    form.onsubmit = async event => {
      event.preventDefault();
      if (!title.value.trim()) { notice('Заполните название сценария.'); return; }
      submit.disabled = true;
      try {
        const draft = { title: title.value.trim(), description: description.value.trim(), instruction: instruction.value.trim(), operations: source.operations, formats: source.formats, icon: source.icon, color: source.color };
        if (builtin) await saveScenario(draft); else await updateScenario(s.id, draft);
        await loadWorkflow(); closeSheet();
      } catch (error) { notice(error.message); } finally { submit.disabled = false; }
    };
    title.focus();
  }
  function libraryRow(s) {
    const row = el('div', undefined, 'catalog-row');
    row.style.setProperty('--accent', s.color);
    const live = workflow.get(s.id);
    const detail = button('', () => scenarioDetails(s, detail), 'catalog-detail');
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
      const group = getScenarios().filter(include);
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
    libraryMotion = library.animate(closing ? [{...full, offset:0}, {...full, offset:.28}, {...compact, offset:1}] : [compact,full], {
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
  $('new-scenario').onclick = async () => {
    const sheet = $('sheet');
    openSheet('Создать сценарий', $('new-scenario'));
    const host = el('div', 'Загружаю операции…');
    $('sheetBody').append(host);
    try {
      const [{ mountNewScenarioSheet }, catalog] = await Promise.all([import('./new-scenario-sheet.jsx'), loadCatalog()]);
      mountNewScenarioSheet(host, sheet, {
        catalog,
        names: getScenarios().filter(({ id }) => workflow.has(id)).map(({ name }) => name),
        onCancel: closeSheet,
        async onSaved(record) {
          $('libraryQuery').value = '';
          await loadWorkflow();
          closeSheet();
          $('libraryNotice').textContent = 'Сценарий «' + record.title + '» сохранён.';
        },
      });
    } catch (failure) {
      host.textContent = failure.message;
      host.setAttribute('role', 'alert');
    }
  };
  library.oncancel = e => { e.preventDefault(); closeLibrary(); };
  $('libraryQuery').oninput = renderLibrary;
  window.addEventListener('storage', e => {
    if (e.key === connectionKey || e.key === null) {
      disconnected = readConnections();
      syncConnected();
      if (library.open) renderLibrary();
    }
  });

  return { renderLibrary, isDisconnected: (id) => disconnected.has(id) };
}
