import { $, button, el, icon, fileIcon, reduced } from "./dokozavr-dom.js";
import { attachmentUrl, generateChatTitle } from "./dokozavr-api.js";

const messagePrefix = 'dinocube.message.v1.';
const activeKey = 'dinocube.active.v1';
const pinnedKey = 'dinocube.pinned-rooms.v1';
const messagePageSize = 30;
const historyDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function createChatHistory({
  uid, renderMessage, isBusy, notice, reportStartupIssue,
  beforeNewChat, readDraft, restoreDraft, onRoomChanged,
}) {
  const entries = new Map();
  const drafts = new Map();
  const formattedReplies = new Set();
  const render = (message) => {
    const node = renderMessage(message, (dispose) => formattedReplies.add(dispose));
    node.dataset.messageId = message.messageId || '';
    return node;
  };
  let room = uid();
  let visibleMessageCount = 0;
  let latestThreadMessageAt = -Infinity;
  let clearingChat = false;
  let pinned = new Set();

  function ingest(key, raw) {
    try {
      const message = JSON.parse(raw);
      if (typeof message?.room === 'string' && typeof message.text === 'string' && Number.isFinite(message.at)) {
        entries.set(key, message);
      }
    } catch {
      // Old or damaged storage entries can be skipped without losing the rest of the history.
    }
  }

  try {
    room = sessionStorage.getItem(activeKey) || room;
    try {
      const savedPins = JSON.parse(localStorage.getItem(pinnedKey) || '[]');
      if (Array.isArray(savedPins)) pinned = new Set(savedPins.filter((id) => typeof id === 'string'));
    } catch { /* Ignore damaged pin metadata without losing chat history. */ }
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(messagePrefix)) ingest(key, localStorage.getItem(key));
    }
  } catch {
    reportStartupIssue('Хранилище браузера недоступно. История доступна только в этой вкладке.');
  }

  function addMessage(text, role, title = '', color = '', extra = {}) {
    const firstUserMessage = role === 'user' && text.trim() && ![...entries.values()].some((item) => item.room === room && item.role === 'user');
    const at = Math.max(Date.now(), latestThreadMessageAt + 1);
    const message = { text, role, title, color, ...extra, room, at, messageId: uid() };
    const key = messagePrefix + message.messageId;
    entries.set(key, message);
    try {
      localStorage.setItem(key, JSON.stringify(message));
      sessionStorage.setItem(activeKey, room);
    } catch {
      notice('Сообщение доступно только до закрытия страницы.');
    }
    latestThreadMessageAt = message.at;
    visibleMessageCount += 1;
    $('welcome').classList.add('gone');
    $('log').append(render(message));
    scrollToLatest();
    if ($('history').classList.contains('open')) renderRooms();
    if ($('filesPanel').classList.contains('open')) renderFiles();
    if (firstUserMessage && text.length <= 4000 && !extra.attachments?.length && !extra.skipModelTitle && window.confirm(
      'Сформировать название чата с помощью DeepSeek? Для этого будет отправлен текст первого сообщения:\n\n' + text,
    )) {
      void nameRoom(key, message);
    }
    return key;
  }

  async function nameRoom(key, original) {
    try {
      const result = await generateChatTitle(original.text);
      const title = typeof result.text === 'string' ? result.text.trim().slice(0, 80) : '';
      if (!title || !entries.has(key)) return;
      const stored = localStorage.getItem(key);
      if (!stored) return;
      const current = JSON.parse(stored);
      if (current.room !== original.room || current.roomTitle) return;
      const updated = { ...current, roomTitle: title };
      localStorage.setItem(key, JSON.stringify(updated));
      entries.set(key, updated);
      if ($('history').classList.contains('open')) renderRooms();
    } catch {
      // The first message remains the title if the model or storage is unavailable.
    }
  }

  function updateCheck(key, changes) {
    const previous = entries.get(key);
    if (!previous?.pendingCheck) return;
    const message = { ...previous, ...changes };
    entries.set(key, message);
    try {
      localStorage.setItem(key, JSON.stringify(message));
    } catch {
      if (changes.pendingCheck === null || !previous.pendingCheck.runId && changes.pendingCheck) {
        notice('Не удалось сохранить статус проверки в браузере.');
      }
    }
    if (message.room === room) {
      if (message.pendingCheck) {
        const status = $('log').querySelector(`[data-message-id="${CSS.escape(message.messageId)}"] [role="status"]`);
        if (status) status.textContent = message.text;
      } else {
        renderThread();
      }
    }
    if (!message.pendingCheck && $('history').classList.contains('open')) renderRooms();
  }

  function pendingChecks() {
    return [...entries].filter(([, message]) => message.pendingCheck).sort((a, b) => a[1].at - b[1].at);
  }

  function readCheck(key) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) ingest(key, raw);
    } catch {
      // The current tab can still use its copy.
    }
    return entries.get(key);
  }
  function scrollToLatest() {
    const log = $('log');
    log.scrollTop = log.scrollHeight;
    const last = log.lastElementChild;
    if (last?.classList.contains('reply') && last.offsetHeight > log.clientHeight) {
      log.scrollTop += last.getBoundingClientRect().top - log.getBoundingClientRect().top;
    }
  }
  function renderThread() {
    const log = $('log');
    for (const dispose of formattedReplies) dispose();
    formattedReplies.clear();
    const current = [...entries.values()].filter((m) => m.room === room).sort((a, b) => a.at - b.at);
    const count = Math.max(messagePageSize, visibleMessageCount);
    let first = Math.max(0, current.length - count);
    visibleMessageCount = current.length - first;
    latestThreadMessageAt = current.at(-1)?.at ?? -Infinity;
    $('welcome').classList.toggle('gone', current.length > 0);
    log.replaceChildren(...current.slice(first).map(render));
    if (first > 0) {
      const earlier = button('Показать предыдущие сообщения', () => {
        const following = earlier.nextElementSibling;
        const position = following.getBoundingClientRect().top;
        const start = Math.max(0, first - messagePageSize);
        earlier.after(...current.slice(start, first).map(render));
        visibleMessageCount += first - start;
        first = start;
        if (first === 0) {
          const restoreFocus = document.activeElement === earlier;
          earlier.remove();
          if (restoreFocus) {
            following.tabIndex = -1;
            following.focus({ preventScroll: true });
          }
        }
        log.scrollTop += following.getBoundingClientRect().top - position;
      }, 'earlier-messages');
      log.prepend(earlier);
    }
    scrollToLatest();
  }
  function renderRooms() {
    const rooms = new Map();
    for (const message of [...entries.values()].sort((a, b) => a.at - b.at)) {
      const first = rooms.get(message.room);
      rooms.set(message.room, { title: message.roomTitle || first?.title || message.text || message.attachments?.[0]?.title || 'Чат', at: message.at, scenario: first?.scenario || (message.role === 'user' ? message.title : ''), hasFiles: first?.hasFiles || !!message.attachments?.length, pending: (first?.pending || 0) + Number(!!message.pendingCheck) });
    }
    const ordered = [...rooms].sort((a, b) => Number(pinned.has(b[0])) - Number(pinned.has(a[0])) || b[1].at - a[1].at);
    $('rooms').replaceChildren(...ordered.map(([id, item]) => {
      const row = el('div', undefined, 'room-row');
      const open = button(item.title.slice(0, 82), () => switchRoom(id), 'room-open');
      const meta = el('small', undefined, 'room-meta');
      if (item.hasFiles) { const mark = icon('clip'); mark.setAttribute('aria-label', 'Есть вложения'); mark.removeAttribute('aria-hidden'); meta.append(mark); }
      meta.append(document.createTextNode([item.scenario, item.pending && `В ожидании или работе: ${item.pending}`, historyDate.format(new Date(item.at))].filter(Boolean).join(' · ')));
      open.append(meta);
      open.setAttribute('aria-current', room === id);
      const actions = el('div', undefined, 'room-actions');
      const rename = button('', () => renameRoom(id, item), 'room-rename');
      rename.append(icon('pen'));
      rename.title = 'Переименовать';
      rename.setAttribute('aria-label', 'Переименовать чат: ' + item.title);
      const pin = button('', () => togglePin(id), 'room-pin');
      pin.append(icon('pin'));
      pin.title = pinned.has(id) ? 'Открепить' : 'Закрепить';
      pin.setAttribute('aria-label', (pinned.has(id) ? 'Открепить чат: ' : 'Закрепить чат: ') + item.title);
      pin.setAttribute('aria-pressed', String(pinned.has(id)));
      const remove = button('', () => deleteRoom(id, item), 'room-delete');
      remove.append(icon('trash'));
      remove.title = 'Удалить';
      remove.setAttribute('aria-label', 'Удалить чат: ' + item.title);
      actions.append(rename, pin, remove);
      row.append(open, actions);
      return row;
    }));
    if (!rooms.size) $('rooms').textContent = 'Пока нет сохранённых чатов.';
  }

  function renameRoom(id, item) {
    const value = window.prompt('Название чата (до 80 символов):', item.title);
    if (value === null) return;
    const title = value.trim().replace(/\s+/gu, ' ');
    if (!title || title.length > 80) {
      notice('Введите название от 1 до 80 символов.');
      return;
    }
    const messages = [...entries].filter(([, message]) => message.room === id).sort((a, b) => a[1].at - b[1].at);
    const target = messages.find(([, message]) => message.roomTitle)
      || messages.find(([, message]) => message.role === 'user') || messages[0];
    if (!target) return;
    const [key, message] = target;
    const updated = { ...message, roomTitle: title };
    try { localStorage.setItem(key, JSON.stringify(updated)); }
    catch { notice('Не удалось сохранить название чата.'); return; }
    entries.set(key, updated);
    renderRooms();
  }

  function savePins() {
    try { localStorage.setItem(pinnedKey, JSON.stringify([...pinned])); }
    catch { notice('Не удалось сохранить закрепление чата.'); }
  }

  function togglePin(id) {
    if (pinned.has(id)) pinned.delete(id); else pinned.add(id);
    savePins();
    renderRooms();
  }

  function deleteRoom(id, item) {
    if (isBusy() || item.pending) { notice('Дождитесь завершения операции перед удалением чата.'); return; }
    if (!window.confirm('Удалить чат «' + item.title.slice(0, 82) + '»?')) return;
    for (const [key, message] of entries) {
      if (message.room !== id) continue;
      try { localStorage.removeItem(key); }
      catch { notice('Не удалось удалить чат из хранилища браузера.'); return; }
      entries.delete(key);
    }
    drafts.delete(id);
    if (pinned.delete(id)) savePins();
    if (id === room) {
      beforeNewChat();
      room = uid();
      visibleMessageCount = 0;
      try { sessionStorage.setItem(activeKey, room); } catch {}
      restoreDraft(undefined);
      renderThread();
      onRoomChanged();
    }
    renderRooms();
    if ($('filesPanel').classList.contains('open')) renderFiles();
  }


  function renderFiles() {
    const list = $('filesList');
    const files = [...entries.values()].filter((m) => m.attachments?.length).sort((a, b) => b.at - a.at);
    list.replaceChildren();
    for (const message of files) for (const file of message.attachments) {
      const row = el('div', undefined, 'files-row');
      const jump = button('', () => goToMessage(message), 'files-jump');
      jump.title = file.title;
      jump.append(fileIcon(file.format), el('span', file.title));
      const menu = el('details', undefined, 'files-menu');
      const summary = el('summary', '⋯'); summary.setAttribute('aria-label', 'Действия с файлом ' + file.title);
      const actions = el('div', undefined, 'files-actions');
      const url = attachmentUrl(file);
      if (url) {
        const open = el('a', 'Открыть файл');
        open.href = url; open.target = '_blank'; open.rel = 'noopener';
        actions.append(open);
      }
      actions.append(button('Перейти к сообщению', () => { menu.open = false; goToMessage(message); }));
      menu.append(summary, actions); row.append(jump, menu);
      function positionMenu() {
        const rect = summary.getBoundingClientRect();
        const width = Math.min(220, window.innerWidth - 16);
        actions.style.width = width + 'px';
        actions.style.left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)) + 'px';
        const height = actions.offsetHeight;
        actions.style.top = (rect.bottom + height + 8 <= window.innerHeight ? rect.bottom : Math.max(8, rect.top - height)) + 'px';
      }
      menu.ontoggle = () => {
        if (!menu.open) return;
        list.querySelectorAll('.files-menu[open]').forEach((other) => { if (other !== menu) other.open = false; });
        positionMenu();
      };
      row.oncontextmenu = (event) => { event.preventDefault(); menu.open = true; positionMenu(); summary.focus(); };
      list.append(row);
    }
    if (!files.length) list.append(el('p', 'Вложения из сообщений появятся здесь.'));
  }
  function goToMessage(message) {
    if (isBusy()) { notice('Дождитесь завершения операции.'); return; }
    if (message.room !== room) switchRoom(message.room);
    visibleMessageCount = [...entries.values()].filter((m) => m.room === room).length;
    renderThread();
    const target = [...$('log').children].find((node) => node.dataset.messageId === message.messageId);
    target?.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
    if (target) { target.tabIndex = -1; target.focus({ preventScroll: true }); }
    toggleFiles(false);
  }
  document.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.files-menu')) $('filesList').querySelectorAll('.files-menu[open]').forEach((menu) => { menu.open = false; });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const menu = $('filesList').querySelector('.files-menu[open]');
    if (menu) { menu.open = false; menu.querySelector('summary').focus(); event.stopPropagation(); }
  });
  $('filesList').addEventListener('scroll', () => $('filesList').querySelectorAll('.files-menu[open]').forEach((menu) => { menu.open = false; }));
  window.addEventListener('resize', () => $('filesList').querySelectorAll('.files-menu[open]').forEach((menu) => { menu.open = false; }));
  function toggleFiles(open) {
    $('filesPanel').classList.toggle('open', open);
    $('filesBody').inert = !open;
    $('filesToggle').setAttribute('aria-expanded', String(open));
    if (open) renderFiles();
    else if ($('filesBody').contains(document.activeElement)) $('filesToggle').focus();
  }
  $('filesToggle').onclick = () => toggleFiles(!$('filesPanel').classList.contains('open'));

  function toggleHistory(open) {
    $('history').classList.toggle('open', open);
    $('historyBody').inert = !open;
    $('historyToggle').setAttribute('aria-expanded', open);
    if (open) renderRooms();
    else if ($('history').contains(document.activeElement)) $('historyToggle').focus();
  }

  $('historyToggle').onclick = () => toggleHistory(!$('history').classList.contains('open'));
  $('fresh').onclick = async () => {
    if (clearingChat || isBusy()) return;
    clearingChat = true;
    try {
      toggleHistory(false);
      beforeNewChat();
      if (!reduced() && $('log').childElementCount) {
        await $('log').animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: 'ease-out' }).finished;
      }
      switchRoom(uid());
    } finally {
      clearingChat = false;
    }
  };

  function switchRoom(id) {
    if (isBusy()) { notice('Дождитесь завершения операции.'); return; }
    drafts.set(room, readDraft());
    if (id !== room) visibleMessageCount = 0;
    room = id;
    try { sessionStorage.setItem(activeKey, id); } catch {}
    restoreDraft(drafts.get(id));
    toggleHistory(false);
    renderThread();
    onRoomChanged();
  }
  window.addEventListener('storage', (event) => {
    if (event.key === pinnedKey) {
      try {
        const values = JSON.parse(event.newValue || '[]');
        pinned = new Set(Array.isArray(values) ? values.filter((id) => typeof id === 'string') : []);
      } catch { pinned = new Set(); }
    } else if (event.key === null) {
      entries.clear();
      pinned.clear();
      renderThread();
    } else if (event.key.startsWith(messagePrefix)) {
      const previousRoom = entries.get(event.key)?.room;
      if (event.newValue) ingest(event.key, event.newValue);
      else entries.delete(event.key);
      if (previousRoom === room || entries.get(event.key)?.room === room) renderThread();
    } else {
      return;
    }
    if ($('history').classList.contains('open')) renderRooms();
  });
  function latestAssistantMessage() {
    let latest;
    for (const message of entries.values()) {
      if (message.room === room && message.role === 'assistant' && !message.pendingCheck
          && (!latest || message.at >= latest.at)) latest = message;
    }
    return latest;
  }

  function recentChatContext() {
    return [...entries.values()]
      .filter((message) => message.room === room && message.generalChat && message.text.length <= 4000)
      .sort((a, b) => a.at - b.at).slice(-8)
      .map(({ role, text }) => ({ role, content: text }));
  }

  return { addMessage, updateCheck, pendingChecks, readCheck, renderThread, toggleHistory, isChangingRoom: () => clearingChat, latestAssistantMessage, recentChatContext };
}
