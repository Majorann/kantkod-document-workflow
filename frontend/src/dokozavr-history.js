import { $, button, el, reduced } from "./dokozavr-dom.js";

const messagePrefix = 'dinocube.message.v1.';
const activeKey = 'dinocube.active.v1';
const messagePageSize = 30;
const historyDate = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export function createChatHistory({
  uid, renderMessage, isBusy, notice, reportStartupIssue,
  beforeNewChat, readDraft, restoreDraft, onRoomChanged,
}) {
  const entries = new Map();
  const drafts = new Map();
  const formattedReplies = new Set();
  const render = (message) => renderMessage(message, (dispose) => formattedReplies.add(dispose));
  let room = uid();
  let visibleMessageCount = 0;
  let latestThreadMessageAt = -Infinity;
  let clearingChat = false;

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
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(messagePrefix)) ingest(key, localStorage.getItem(key));
    }
  } catch {
    reportStartupIssue('Хранилище браузера недоступно. История доступна только в этой вкладке.');
  }

  function addMessage(text, role, title = '', color = '', extra = {}) {
    const message = { text, role, title, color, ...extra, room, at: Date.now() };
    const key = messagePrefix + uid();
    entries.set(key, message);
    try {
      localStorage.setItem(key, JSON.stringify(message));
      sessionStorage.setItem(activeKey, room);
    } catch {
      notice('Сообщение доступно только до закрытия страницы.');
    }
    if (message.at >= latestThreadMessageAt) {
      latestThreadMessageAt = message.at;
      visibleMessageCount += 1;
      $('welcome').classList.add('gone');
      $('log').append(render(message));
      scrollToLatest();
    } else {
      renderThread();
    }
    if ($('history').classList.contains('open')) renderRooms();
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
      rooms.set(message.room, { title: first?.title || message.text, at: message.at });
    }
    const ordered = [...rooms].sort((a, b) => b[1].at - a[1].at);
    $('rooms').replaceChildren(...ordered.map(([id, item]) => {
      const row = button(item.title.slice(0, 82), () => switchRoom(id));
      row.append(el('small', historyDate.format(new Date(item.at))));
      row.setAttribute('aria-current', room === id);
      return row;
    }));
    if (!rooms.size) $('rooms').textContent = 'Пока нет сохранённых чатов.';
  }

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
    if (event.key === null) {
      entries.clear();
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
      if (message.room === room && message.role === 'assistant' && (!latest || message.at >= latest.at)) latest = message;
    }
    return latest;
  }

  function recentChatContext() {
    return [...entries.values()]
      .filter((message) => message.room === room && message.generalChat && message.text.length <= 4000)
      .sort((a, b) => a.at - b.at).slice(-8)
      .map(({ role, text }) => ({ role, content: text }));
  }

  return { addMessage, renderThread, toggleHistory, isChangingRoom: () => clearingChat, latestAssistantMessage, recentChatContext };
}
