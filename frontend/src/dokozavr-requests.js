import { freshDocuments, runScenario, sendChat, waitForRecognition } from "./dokozavr-api.js";
import { approveTransfer } from "./dokozavr-transfer.js";

const legacyOperations = new Map([
  ['all', 'full_ai'],
  ['spell', 'spelling'],
  ['links', 'package'],
  ['logic', 'full_ai'],
]);

export function createRequests({
  addMessage, recentChatContext, notice, workflow, isUnavailable, setBusy, setPhase,
  readComposer, clearText, documentLabel, hidePicker, chooseRoles, replaceDocuments,
}) {
  function noteProgress(progress) {
    setPhase(progress?.total ? `Обрабатываю документы · ${progress.completed} / ${progress.total}` : 'Обрабатываю документы…');
  }

  function addResult(result, scenario, request) {
    const text = result.markdown?.trim() || result.summary?.trim();
    if (!text) throw new Error('Ответ пуст. Нужна ручная сверка.');
    addMessage(text, 'assistant', scenario?.name || 'Докозавр', scenario?.color, { result, request });
  }

  async function sendExcerpt(source, request) {
    if (isUnavailable()) return;
    const question = request.query ? '\n\nЗапрос: ' + request.query : '';
    setBusy(true);
    try {
      if (!await approveTransfer(`Отправить запрос и эту выдержку из «${source.title}»?\n\n${source.quote}${question}`)) return;
      noteProgress();
      const next = { ...request, permissions: { allow_model: true, excerpt_ids: [source.id] } };
      addResult(await runScenario(next, noteProgress), { name: 'DeepSeek' }, next);
    } catch (error) {
      notice(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendGeneralChat(text, scenario) {
    const instruction = scenario && !scenario.isBuiltIn
      ? [scenario.prompt, scenario.outputFormat, scenario.jurisdiction, scenario.sources].filter(Boolean).join('\n')
      : '';
    const content = [instruction, text].filter(Boolean).join('\n\n');
    if (content.length > 4000) throw new Error('Сократите сообщение до 4000 символов вместе с инструкцией сценария.');
    const history = recentChatContext();
    const messages = [...history, { role: 'user', content }];
    const preview = messages.map((message) => (message.role === 'user' ? 'Вы: ' : 'DeepSeek: ') + message.content).join('\n\n');
    if (!await approveTransfer('Отправить в DeepSeek эти сообщения?\n\n' + preview)) return;
    setPhase('Жду ответ DeepSeek…');
    const reply = await sendChat(messages);
    if (!reply.text?.trim()) throw new Error('DeepSeek вернул пустой ответ.');
    clearText();
    addMessage(text, 'user', scenario?.name, scenario?.color, { generalChat: true });
    addMessage(reply.text, 'assistant', 'DeepSeek', scenario?.color, { generalChat: true });
  }

  async function run() {
    if (isUnavailable()) return;
    const { text, scenario, selected, documents, mentionIds, impact } = readComposer();
    if (!text && !documents.length) return;
    if (/(?:^|\s)[$@]\w*/u.test(text)) {
      notice('Выберите сценарий через $ или документ через @ из подсказок.');
      return;
    }
    const defaultOperation = documents.length && !scenario?.isBuiltIn ? (scenario ? 'summary' : 'search') : null;
    const id = workflow.has(selected) ? selected : legacyOperations.get(selected) ?? defaultOperation;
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
    setBusy(true);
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
          setPhase('Распознаю PDF…');
        });
      }
      const fresh = await freshDocuments(document_ids);
      replaceDocuments(fresh);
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
      clearText();
      const attachments = scoped.map((doc) => (mentionIds.includes(doc.id) ? '@' : '📎 ') + documentLabel(doc));
      addMessage([text, ...attachments].filter(Boolean).join('\n'), 'user', scenario && '$' + scenario.name, scenario?.color);
      noteProgress();
      addResult(await runScenario(request, noteProgress), scenario, request);
    } catch (error) {
      addMessage(error.message, 'assistant', 'Докозавр', scenario?.color);
    } finally {
      setBusy(false);
    }
  }

  return { run, sendExcerpt };
}
