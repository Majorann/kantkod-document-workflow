import {
  getDocument, loadCatalog, loadCustom, loadLibrary, loadRecognition, queueRecognition,
  recognizeImageWithDeepSeek, upload,
} from "./dokozavr-api.js";
import { $, el, button, fileIcon, icon } from "./dokozavr-dom.js";
import { stamp, uid } from "./dokozavr-presets.js";
import { impactRoles } from "./scenario-fields.js";
import { approveTransfer } from "./dokozavr-transfer.js";
import { createRequests } from "./dokozavr-requests.js";

export function createComposer({
  workflow, addMessage, recentChatContext, getScenarios, setScenarios, isDisconnected, isChangingRoom,
  notice, renderRail, renderLibrary, renderThread,
}) {
  let selected = null;
  let documents = [], mentionIds = [], impact = {};
  let loading = false, busy = false, phase = '';

  const editorInput = $('draft');
  const picker = $('composer-picker');
  const documentLimit = 20;
  const modes = {
    chat: ['Чат с DeepSeek', 'Напишите сообщение', 'Отправить'],
    search: ['Поиск', 'Номер документа или вопрос', 'Найти'],
    summary: ['Сводка', 'Что выделить в сводке? (необязательно)', 'Собрать сводку'],
    package: ['Проверка комплекта', '', 'Проверить комплект'],
    change_impact: ['Сверка срока', '', 'Сверить срок'],
    consultation: ['Консультация', 'Задайте вопрос', 'Отправить'],
    spelling: ['Орфография', '', 'Проверить орфографию'],
    full_ai: ['Полная ИИ-проверка', 'Что проверить? (необязательно)', 'Проверить с DeepSeek'],
  };
  const revisionDropZones = [impactRoles[0], impactRoles[2], impactRoles[1]];
  const instructionRole = impactRoles[2][0];
  const impactTime = new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
  const formatsLabel = (formats) => formats.map((format) => format.toUpperCase()).join(', ');
  let pickerMode = null, summaryFormat = 'overview', attachmentIssues = [], fileSelection = {};
  let pendingInstructions = [];
  let catalogIssue = 'Загружаю каталог сценариев…', modelAvailable = false, modelIssue = '';
  let recognition = new Map(), recognitionIssue = '', recognitionTimer;

  const launchChoices = () => getScenarios().filter(({ id }) => workflow.has(id) && !isDisconnected(id));
  const currentId = () => selected === 'chat' || workflow.has(selected) ? selected : 'search';
  const currentScenario = () => getScenarios().find(({ id }) => id === currentId() && workflow.has(id));
  const roleFiles = (role) => impact[role] || [];
  const roleValues = () => impactRoles.flatMap(([role]) => roleFiles(role).map(({ id }) => id));
  const instructionFields = () => pendingInstructions.length || roleFiles(instructionRole).length
    ? pendingInstructions : ['instruction-default'];
  const accepts = (doc) => workflow.get(currentId())?.draft.formats.includes(doc.format);
  const scope = () => {
    const ids = currentId() === 'change_impact' ? roleValues() : mentionIds;
    return documents.filter(({ id }) => !ids.length || ids.includes(id));
  };

  function selectScenario(id) {
    if (busy || loading || (id && id !== 'chat' && !workflow.has(id))) return;
    selected = id;
    attachmentIssues = [];
    if (id === 'change_impact') mentionIds = [];
    hidePicker();
    renderRail();
    renderChips();
    refreshRecognition();
  }

  function focusComposer() {
    const target = editorInput.hidden ? $('attach') : editorInput;
    target.focus({ preventScroll: true });
  }

  async function loadWorkflow() {
    const previousModelAvailability = modelAvailable;
    try {
      const [catalog, custom] = await Promise.all([
        loadCatalog(),
        loadCustom().catch((error) => { notice(error.message); return []; }),
      ]);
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
      workflow.clear();
      const known = entries.map((entry) => {
        const { id, draft } = entry;
        workflow.set(id, entry);
        return {
          id, name: modes[id]?.[0] || draft.title, description: draft.description, prompt: draft.instruction,
          outputFormat: '', color: colors[draft.color] || '#a4a7b2', icon: icons[draft.icon] || 'custom',
          isBuiltIn: Boolean(modes[id]), createdAt: stamp(), updatedAt: stamp(), jurisdiction: '', sources: '',
        };
      });
      setScenarios([...known, ...getScenarios().filter(({ id }) => !workflow.has(id))]);
      catalogIssue = '';
    } catch (error) {
      catalogIssue = error.message || 'Каталог сценариев недоступен. Обновите страницу.';
    }
    renderRail();
    renderChips();
    if (modelAvailable !== previousModelAvailability) renderThread();
    if ($('library').open) renderLibrary();
  }

  function inputIssue(showMissing = true) {
    const id = currentId();
    if (id === 'chat') {
      if (documents.length) return 'Уберите прикрепления или выберите поиск по документам.';
      if (!modelAvailable) return modelIssue || 'Чат с DeepSeek недоступен.';
      return editorInput.value.trim() || !showMissing ? '' : 'Введите сообщение.';
    }
    const spec = workflow.get(id);
    if (!spec) return catalogIssue;
    if (!spec.available) return spec.unavailable_reasons.join(' ') || 'Сценарий недоступен.';
    const text = editorInput.hidden ? '' : editorInput.value.trim();
    if (id === 'search' && !text) return showMissing ? 'Введите номер документа или вопрос.' : '';
    if (id === 'search' && !documents.length && text.length > 400) return 'Для поиска по библиотеке сократите запрос до 400 символов.';
    if (id === 'consultation' && !documents.length && !modelAvailable) return modelIssue || 'Веб-поиск DeepSeek недоступен.';
    if (id === 'consultation' && !text) return showMissing ? 'Введите вопрос.' : '';
    if (id === 'consultation' && !documents.length) {
      if (text.length > 1000 || text.includes('@')) return 'Введите публичный вопрос до 1000 символов без упоминаний @.';
    }
    const eligible = scope().filter(accepts);
    if (id === 'change_impact') {
      const roles = roleValues();
      if (!impactRoles.every(([role]) => roleFiles(role).length)
        || !roles.every((value) => eligible.some(({ id }) => id === value))) {
        return showMissing ? 'Добавьте обе редакции и хотя бы одну связанную инструкцию.' : '';
      }
      return '';
    }
    if (!(id === 'search' && !documents.length) && eligible.length < spec.min_documents) {
      return showMissing ? 'Прикрепите ' + formatsLabel(spec.draft.formats) + ' для этого сценария.' : '';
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
    $('scenario-issue').textContent = phase || inputIssue(false);
    $('send').disabled = loading || busy || Boolean(issue);
    $('attach').disabled = loading || busy || !workflow.has(currentId());
    $('quick-scenario').disabled = loading || busy;
  }

  function renderOptions() {
    const container = $('scenario-options');
    container.replaceChildren();
    if (currentId() === 'summary') {
      const formats = el('div', undefined, 'summary-formats');
      formats.setAttribute('role', 'group');
      formats.setAttribute('aria-label', 'Формат сводки');
      for (const [value, title] of [['overview', 'Обзор'], ['tasks', 'Таблица поручений']]) {
        const option = button(title, () => {
          summaryFormat = value;
          for (const peer of formats.children) peer.setAttribute('aria-pressed', String(peer === option));
        });
        option.setAttribute('aria-pressed', String(summaryFormat === value));
        option.disabled = loading || busy;
        formats.append(option);
      }
      container.append(formats);
    } else if (currentId() === 'change_impact') {
      container.append(renderImpactTimeline());
    }
  }

  function renderImpactTimeline() {
    const timeline = el('ol', undefined, 'impact-timeline');
    timeline.setAttribute('aria-label', 'Хронология добавления документов');
    const events = [];
    const fields = instructionFields();
    for (const [role, title] of revisionDropZones) {
      const batches = Map.groupBy(roleFiles(role), ({ at }) => at);
      if (role !== instructionRole && !batches.size) batches.set(null, []);
      for (const [at, files] of batches) events.push({ role, title, at, files, field: '' });
      if (role === instructionRole) {
        for (const field of fields) events.push({ role, title, at: null, files: [], field });
      }
    }
    events.sort((left, right) => (left.at ?? Number.MAX_SAFE_INTEGER) - (right.at ?? Number.MAX_SAFE_INTEGER));
    const lastInstruction = events.findLast(({ role }) => role === instructionRole);
    for (const event of events) {
      const { role, title, at, files, field } = event;
      const row = el('li', undefined, 'impact-event');
      const date = at == null ? el('span', 'Ожидает файл') : el('time', impactTime.format(at));
      date.className = 'impact-time';
      if (at != null) {
        date.dateTime = new Date(at).toISOString();
        date.title = 'Время добавления файла';
      }
      const card = el('div', undefined, 'impact-card');
      const header = el('div', undefined, 'impact-card-heading');
      header.append(el('strong', files.length > 1 ? 'Связанные инструкции' : title));
      const actions = el('div', undefined, 'impact-card-actions');
      if (field || role !== instructionRole) {
        const label = files.length ? 'Заменить' : 'Добавить файл';
        const slot = button(label, () => openAttachmentPicker(role, field));
        slot.id = 'slot-' + (field || role);
        slot.disabled = loading || busy;
        slot.setAttribute('aria-label', label + ' — ' + title + (fields.length > 1 && field ? ' ' + (fields.indexOf(field) + 1) : ''));
        slot.setAttribute('aria-controls', picker.id);
        slot.setAttribute('aria-expanded', 'false');
        actions.append(slot);
      }
      if (field && (fields.length > 1 || roleFiles(instructionRole).length)) {
        const removeField = button('×', () => {
          hidePicker();
          pendingInstructions = fields.filter((id) => id !== field);
          renderChips();
          $('add-instruction-field').focus();
        });
        removeField.disabled = loading || busy;
        removeField.setAttribute('aria-label', 'Убрать пустое поле инструкции');
        actions.append(removeField);
      }
      if (event === lastInstruction) {
        const addField = button('+', () => {
          hidePicker();
          const next = uid();
          pendingInstructions = [...fields, next];
          renderChips();
          $('slot-' + next).focus();
        });
        addField.id = 'add-instruction-field';
        addField.disabled = loading || busy || fields.length + roleFiles(instructionRole).length >= documentLimit - 2;
        addField.setAttribute('aria-label', 'Добавить поле для связанной инструкции');
        actions.append(addField);
      }
      if (actions.childElementCount) header.append(actions);
      card.append(header);
      if (files.length) {
        const list = el('ul', undefined, 'impact-files');
        for (const { id } of files) {
          const doc = documents.find((item) => item.id === id);
          const name = doc ? documentLabel(doc) : id;
          const item = el('li');
          const detail = el('div');
          const status = el('small');
          status.dataset.impactDocument = id;
          const label = el('div', undefined, 'impact-file-label');
          label.append(fileIcon(doc?.format), el('span', name));
          detail.append(label, status);
          const remove = button('×', () => {
            removeAttachment(id);
            $(role === instructionRole ? 'add-instruction-field' : 'slot-' + role)?.focus();
          });
          remove.disabled = loading || busy;
          remove.setAttribute('aria-label', 'Убрать — ' + name);
          item.append(detail, remove);
          list.append(item);
        }
        card.append(list);
      }
      row.append(date, card);
      timeline.append(row);
    }
    return timeline;
  }

  function renderChips() {
    const id = currentId();
    const spec = workflow.get(id);
    const [, label, action] = !selected ? ['', 'Напишите сообщение', 'Отправить']
      : modes[id] || ['', 'Уточнение (необязательно)', 'Запустить'];
    const scenarioName = selected ? (modes[id]?.[0] || currentScenario()?.name) : '';
    $('quick-scenario').textContent = scenarioName || 'Сценарии';
    $('composer').setAttribute('aria-label', scenarioName || 'Написать сообщение');
    editorInput.hidden = !label;
    editorInput.placeholder = label;
    editorInput.setAttribute('aria-label', label || 'Сообщение');
    $('send').replaceChildren(icon(action === 'Найти' ? 'search' : 'up'));
    $('send').setAttribute('aria-label', action);
    $('send').title = action;
    const attachLabel = spec?.draft.formats.length === 1 ? 'Прикрепить PDF' : 'Прикрепить';
    $('attach').setAttribute('aria-label', attachLabel);
    $('attach').title = attachLabel;
    renderOptions();
    renderFiles();
    sizeInput();
  }

  function renderFiles() {
    const box = $('chips');
    box.replaceChildren();
    const id = currentId();
    const assigned = id === 'change_impact' ? new Set(roleValues()) : new Set();
    for (const status of $('scenario-options').querySelectorAll('[data-impact-document]')) {
      const doc = documents.find(({ id }) => id === status.dataset.impactDocument);
      if (doc) status.textContent = fileStatus(doc, id);
    }
    for (const doc of documents) {
      if (assigned.has(doc.id)) continue;
      const row = el('div', undefined, 'chip');
      const name = documentLabel(doc);
      const label = (mentionIds.includes(doc.id) ? '@' : '') + name;
      const preview = doc.image_ocr && doc.original_url?.startsWith('/api/v1/scenarios/documents/');
      const title = el(preview ? 'a' : 'span', label);
      if (preview) {
        title.href = doc.original_url;
        title.target = '_blank';
        title.rel = 'noopener noreferrer';
      }
      row.append(fileIcon(doc.format), title);
      const status = fileStatus(doc, id);
      if (status) row.append(el('small', status));
      if (preview && accepts(doc) && modelAvailable && ['empty', 'failed'].includes(doc.image_ocr.state)) {
        const recognize = button('Распознать через DeepSeek', () => recognizeImage(doc), 'image-ocr-action');
        recognize.disabled = busy || loading;
        row.append(recognize);
      }
      const close = button('×', () => removeAttachment(doc.id));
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

  function fileStatus(doc, scenarioId) {
    if (!accepts(doc)) return 'Будет пропущен · формат не поддерживается';
    if (doc.image_ocr) {
      const engine = doc.image_ocr.engine === 'deepseek' ? 'DeepSeek' : 'Windows';
      return doc.image_ocr.reason || 'Распознано · ' + engine;
    }
    return doc.reason || (doc.format === 'pdf' && ['package', 'change_impact'].includes(scenarioId)
      ? recognition.get(doc.id) || recognitionIssue || 'Уточняю состояние OCR…'
      : mentionIds.length && !mentionIds.includes(doc.id) ? 'Вне области запуска' : '');
  }

  async function recognizeImage(doc) {
    if (busy || loading || !modelAvailable || !doc.version) return;
    const prompt = 'Для распознавания в DeepSeek будет отправлен исходный файл «' + documentLabel(doc)
      + '».\n\nВерсия: ' + doc.version;
    if (!await approveTransfer(prompt, doc.original_url, true)) return;
    loading = true;
    phase = 'Распознаю изображение через DeepSeek…';
    renderChips();
    try {
      const recognized = await recognizeImageWithDeepSeek(doc);
      documents = documents.map((item) => item.id === doc.id ? recognized : item);
    } catch (error) {
      notice(error.message);
    } finally {
      loading = false;
      phase = '';
      renderChips();
      focusComposer();
    }
  }

  function removeAttachment(id) {
    documents = documents.filter((item) => item.id !== id);
    mentionIds = mentionIds.filter((value) => value !== id);
    impact = Object.fromEntries(Object.entries(impact).map(([role, files]) => [role, files.filter((doc) => doc.id !== id)]));
    renderChips();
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

  let pickerTrigger;

  function hidePicker() {
    pickerTrigger?.setAttribute('aria-expanded', 'false');
    pickerTrigger = null;
    picker.hidden = true;
    pickerMode = null;
  }

  function showPicker(mode, title, trigger) {
    hidePicker();
    pickerTrigger = trigger;
    pickerTrigger?.setAttribute('aria-expanded', 'true');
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
    const trigger = $('quick-scenario');
    if (pickerTrigger === trigger) { hidePicker(); return; }
    showSuggestions({ kind: '$', query: '' }, trigger);
    picker.querySelector('button')?.focus();
  };

  function showSuggestions(token, trigger) {
    const isScenario = token.kind === '$';
    const query = token.query.toLocaleLowerCase('ru');
    showPicker('token', isScenario ? 'Сценарии' : 'Упомянуть документ', trigger);
    if (isScenario && !query) {
      for (const [id, label] of [[null, 'Поиск по умолчанию'], ['chat', modes.chat[0]]]) {
        picker.append(button(label, () => {
          if (token.start != null) editorInput.setRangeText('', token.start, token.end, 'end');
          selectScenario(id);
          focusComposer();
        }));
      }
    }
    const options = isScenario
      ? launchChoices()
      : documents.filter(accepts);
    for (const item of options.filter((item) => [item.name || item.title, workflow.get(item.id)?.draft.title]
      .some((label) => label?.toLocaleLowerCase('ru').includes(query)))) {
      const reason = isScenario && workflow.get(item.id)?.unavailable_reasons?.join(' ');
      picker.append(button((isScenario ? '' : '@') + (item.name || documentLabel(item)) + (reason ? ' · ' + reason : ''), () => {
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
    const addedAt = Date.now();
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
          if (task.role) setImpactRole(task.role, doc.id, addedAt, task.field);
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

  function setImpactRole(role, id, at = Date.now(), field = '') {
    const files = roleFiles(role);
    if (files.some((file) => file.id === id)) return;
    if (id && roleValues().includes(id)) {
      throw new Error('Этот PDF уже назначен другой роли.');
    }
    const next = id ? [{ id, at }] : [];
    impact = { ...impact, [role]: role === instructionRole ? [...files, ...next] : next };
    if (field && role === instructionRole) pendingInstructions = pendingInstructions.filter((item) => item !== field);
  }

  $('attach').onclick = () => openAttachmentPicker();

  async function openAttachmentPicker(role = '', field = '') {
    const trigger = role ? $('slot-' + (field || role)) : $('attach');
    if (pickerTrigger === trigger) { hidePicker(); return; }
    const title = role === instructionRole ? 'Добавить инструкции' : impactRoles.find(([key]) => key === role)?.[1];
    showPicker('attach', title || 'Прикрепить документ', trigger);
    const formats = workflow.get(currentId()).draft.formats;
    const fromDisk = button('Выбрать на компьютере', () => {
      fileSelection = { role, field };
      $('doc').accept = formats.map((format) => '.' + format).join(',');
      $('doc').multiple = !role || role === instructionRole;
      $('doc').click();
    });
    picker.append(fromDisk);
    if (role) {
      const assigned = new Set(roleValues());
      const existing = documents.filter((doc) => accepts(doc) && !assigned.has(doc.id));
      for (const doc of existing) {
        picker.append(button(documentLabel(doc), () => {
          setImpactRole(role, doc.id, Date.now(), field);
          hidePicker();
          renderChips();
          $(field ? 'add-instruction-field' : 'slot-' + role)?.focus();
        }));
      }
      if (role !== instructionRole && roleFiles(role).length) {
        picker.append(button('Очистить роль', () => {
          setImpactRole(role, '');
          hidePicker();
          renderChips();
          $('slot-' + role).focus();
        }));
      }
    }
    const search = el('input');
    search.type = 'search';
    search.placeholder = 'Поиск в библиотеке';
    search.setAttribute('aria-label', search.placeholder);
    const matches = el('div');
    matches.append(el('p', 'Загружаю библиотеку…'));
    picker.append(search, matches);
    fromDisk.focus();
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
          role,
          field,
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
  }

  $('doc').onchange = () => {
    const files = Array.from($('doc').files);
    const { role, field } = fileSelection;
    $('doc').value = '';
    fileSelection = {};
    attachLocalFiles(files, role, field);
  };

  function attachLocalFiles(files, role = '', field = '') {
    const formats = workflow.get(currentId())?.draft.formats;
    if (!files.length || !formats || busy || loading) return;
    if (role && role !== instructionRole && files.length !== 1) {
      attachmentIssues = ['Для редакции добавьте один PDF или DOCX.'];
      renderFiles();
      return;
    }
    addDocuments(files.map((file) => ({
      name: file.name,
      role,
      field,
      load: () => {
        if (!formats.includes(file.name.split('.').at(-1).toLowerCase())) {
          throw new Error('Файл пропущен. Для сценария подходят ' + formatsLabel(formats) + '.');
        }
        return upload(file);
      },
    })));
  }

  const dropOverlay = $('file-drop');
  let dragDepth = 0;
  const isFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  const canDrop = () => !$('work').inert && !document.querySelector('dialog[open]')
    && workflow.has(currentId()) && !busy && !loading;
  const dropZones = () => currentId() === 'change_impact' ? revisionDropZones : [['', 'Добавить файлы']];

  function resetFileDrop() {
    dragDepth = 0;
    dropOverlay.hidden = true;
  }

  function dropZoneIndex(event, count) {
    return Math.min(count - 1, Math.max(0, Math.floor(event.clientX / window.innerWidth * count)));
  }

  window.addEventListener('dragenter', (event) => {
    if (!isFileDrag(event) || !canDrop()) return;
    event.preventDefault();
    dragDepth += 1;
  });

  window.addEventListener('dragover', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    if (!canDrop()) {
      event.dataTransfer.dropEffect = 'none';
      resetFileDrop();
      return;
    }
    event.dataTransfer.dropEffect = 'copy';
    if (dropOverlay.hidden) {
      dropOverlay.replaceChildren(...dropZones().map(([role, title]) => {
        const zone = el('div', undefined, 'file-drop-zone');
        zone.append(el('strong', role === instructionRole ? 'Связанные инструкции' : title), el('span', 'Отпустите, чтобы добавить'));
        return zone;
      }));
      dropOverlay.hidden = false;
    }
    const active = dropZoneIndex(event, dropOverlay.children.length);
    for (const [index, zone] of [...dropOverlay.children].entries()) {
      zone.classList.toggle('is-target', index === active);
    }
  });

  window.addEventListener('dragleave', (event) => {
    if (!isFileDrag(event)) return;
    dragDepth -= 1;
    if (dragDepth <= 0) resetFileDrop();
  });
  window.addEventListener('dragend', resetFileDrop);
  window.addEventListener('blur', resetFileDrop);
  window.addEventListener('drop', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    const zones = dropZones();
    const [role] = zones[dropZoneIndex(event, zones.length)];
    resetFileDrop();
    if (canDrop()) {
      const field = role === instructionRole ? instructionFields()[0] : '';
      attachLocalFiles(Array.from(event.dataTransfer.files), role, field);
    }
  });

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
    if (event.key === 'Escape') {
      event.preventDefault();
      const trigger = pickerTrigger;
      hidePicker();
      if (trigger) trigger.focus(); else focusComposer();
      return;
    }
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

  function attachSearchResult(card, query) {
    if (busy || loading) return;
    const { id } = card;
    selectScenario('search');
    editorInput.value = query;
    if (documents.some((doc) => doc.id === id)) { sizeInput(); focusComposer(); return; }
    addDocuments([{ name: card.title, load: () => getDocument(id), recognize: card.ocr_status === 'not_indexed' }]);
  }

  const canUseModel = () => modelAvailable;
  const isBusy = () => busy || loading;
  const { run, sendExcerpt } = createRequests({
    addMessage, recentChatContext, accepts, canUseModel, currentId, currentScenario, documentLabel, editorInput, hidePicker,
    inputIssue, isUnavailable: () => isBusy() || isChangingRoom(), notice, refreshRecognition, roleFiles, scope, workflow,
    readComposer: () => ({ documents, mentionIds, summaryFormat }),
    replaceDocuments: (fresh) => { documents = fresh; },
    setBusy(value) {
      busy = value;
      if (!busy) phase = '';
      renderChips();
    },
    setPhase(value) {
      phase = value;
      sizeInput();
    },
  });
  function readDraft() {
    return { text: editorInput.value, documents, mentionIds, impact, pendingInstructions, selected, summaryFormat, attachmentIssues };
  }
  function restoreDraft(saved) {
    editorInput.value = saved?.text || '';
    documents = saved?.documents ?? [];
    mentionIds = saved?.mentionIds ?? [];
    impact = saved?.impact ?? {};
    pendingInstructions = saved?.pendingInstructions ?? [];
    summaryFormat = saved?.summaryFormat || 'overview';
    attachmentIssues = saved?.attachmentIssues || [];
    hidePicker();
    selected = isDisconnected(saved?.selected) ? null : saved?.selected || null;
  }
  return {
    attachSearchResult, canUseModel, isBusy, launchChoices, loadWorkflow, readDraft, refreshRecognition,
    scenarioLabel: (id) => modes[id]?.[0],
    renderChips, restoreDraft, selectScenario, sendExcerpt,
    selected: () => selected,
    clearSelection: () => { selected = null; },
    focus: focusComposer,
  };
}
