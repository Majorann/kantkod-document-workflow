import { freshDocuments, getDocument, runScenario, searchLibrary, sendChat, waitForRecognition } from "./dokozavr-api.js";
import { impactRoles, tasksPrompt } from "./scenario-fields.js";
import { approveTransfer } from "./dokozavr-transfer.js";
import { approveSearchModel, librarySourcesRequest, searchModelIssue } from "./scenario-assisted-search.js";
import { progressLabel } from "./dokozavr-checks.js";

const instructionRole = impactRoles[2][0];
const shortDeadlineQuestion = /^(?:а\s+)?(?:для\s+)?(первичного|повторного)(?:\s+обращения)?[?!.]*$/iu;

function deadlineFollowUp(text, previous, scope) {
  const match = shortDeadlineQuestion.exec(text);
  if (!match) return null;
  const finding = previous?.result?.findings?.find(({ code, status }) => code === 'verified_reply_deadline' && status === 'confirmed');
  const source = previous?.result?.sources?.find(({ id }) => id === finding?.source_ids[0]);
  const sameDocument = scope.find(({ id }) => id === source?.document_id);
  const document = sameDocument ?? (scope.length === 1 ? scope[0] : null);
  return {
    document,
    query: `Какой срок подготовки ответа на ${match[1].toLowerCase() === 'первичного' ? 'первичное' : 'повторное'} обращение?`,
  };
}

export function createRequests({
  addMessage, latestAssistantMessage, recentChatContext, accepts, canUseModel, currentId, currentScenario, documentLabel, editorInput,
  hidePicker, inputIssue, isUnavailable, notice, readComposer, refreshRecognition,
  replaceDocuments, clearAttachments, roleFiles, scope, setBusy, setPhase, setOcrWaiting, showOcr, workflow, queueChecks,
}) {
  let recognitionWait;
  let submittedDocumentNames = {};

  async function waitForFiles(ids, label) {
    recognitionWait = new AbortController();
    try {
      await waitForRecognition(ids, (status) => {
        showOcr(status);
        setOcrWaiting(true);
        setPhase(label);
      }, recognitionWait.signal);
    } finally {
      recognitionWait = null;
      setOcrWaiting(false);
    }
  }

  function noteProgress(progress, prefix = '') {
    setPhase(prefix + progressLabel(progress));
  }

  function addResult({ result, state }, scenario, request) {
    const text = result.markdown?.trim() || result.summary?.trim();
    if (!text) throw new Error('Ответ пуст. Нужна ручная сверка.');
    const documentNames = { ...submittedDocumentNames, ...Object.fromEntries(readComposer().documents.map ( (doc) => [doc.id, documentLabel(doc)])) };
    addMessage(text, 'assistant', scenario?.name || 'Докозавр', scenario?.color, {
      result, request, runState: state, documentNames,
    });
  }

  async function sendExcerpt(sources, request) {
    if (isUnavailable() || !canUseModel()) return;
    const question = request.query ? '\n\nЗапрос: ' + request.query : '';
    const instructions = workflow.get(request.scenario_id)?.draft.instruction;
    const excerpts = sources.map(({ title, quote, location }) => '«' + title + '»'
      + (location?.kind === 'pdf' ? ' · стр. ' + location.page : '') + '\n' + quote).join('\n\n');
    setBusy(true);
    try {
      const preview = 'Отправить в DeepSeek перечисленные выдержки и их идентификаторы?\n\n' + excerpts + question
        + (instructions ? '\n\nИнструкция сценария: ' + instructions : '');
      if (!await approveTransfer(preview)) return;
      noteProgress();
      const next = { ...request, permissions: { allow_model: true, excerpt_ids: sources.map(({ id }) => id) } };
      const run = await runScenario(next, noteProgress);
      const modelUse = run.result.ai || [];
      const refusal = modelUse.find(({ state }) => state === 'declined' || state === 'unavailable');
      if (refusal && !modelUse.some(({ requests_attempted }) => requests_attempted > 0)) {
        const unverified = run.result.limitations?.some(({ code }) => code === 'excerpts_not_approved');
        const message = unverified
          ? 'Выбранные выдержки не отправлены. Не удалось подтвердить их в текущих версиях документов.'
          : refusal.reason || 'Выдержки не отправлены. Проверьте доступность документов и DeepSeek.';
        addMessage(message, 'assistant', 'DeepSeek');
      } else {
        addResult(run, { name: 'DeepSeek' }, next);
      }
    } catch (error) {
      addMessage(error.message, 'assistant', 'DeepSeek');
    } finally {
      setBusy(false);
    }
  }

  async function runImpactBatch(scenario) {
    const [oldRevision, newRevision] = impactRoles.map(([role]) => roleFiles(role)[0].id);
    const instructions = roleFiles(instructionRole);
    const uploaded = new Map(readComposer().documents.map((doc) => [doc.id, doc]));
    const name = (id) => documentLabel(uploaded.get(id));
    const lines = impactRoles.flatMap(([role, label]) => roleFiles(role).map(({ id }) => label + ' · ' + name(id)));
    addMessage(lines.join('\n'), 'user', scenario.name, scenario.color, { attachments: readComposer().documents.map((doc) => ({ id: doc.id, title: documentLabel(doc), format: doc.format, original_url: doc.original_url })) });
    clearAttachments();
    const revisionIds = [oldRevision, newRevision];
    noteProgress();
    await waitForFiles(revisionIds.filter((id) => uploaded.get(id).format === 'pdf'), 'Распознаю редакции PDF…');
    const revisions = await freshDocuments(revisionIds);
    for (const [index, { id }] of instructions.entries()) {
      const multiple = instructions.length > 1;
      const prefix = multiple ? (index + 1) + ' / ' + instructions.length + ' · ' : '';
      const resultScenario = multiple ? { ...scenario, name: scenario.name + ' · ' + name(id) } : scenario;
      try {
        noteProgress(undefined, prefix);
        if (uploaded.get(id).format === 'pdf') await waitForFiles([id], prefix + 'Распознаю инструкцию…');
        const instruction = await getDocument(id);
        const request = {
          scenario_id: 'change_impact',
          document_ids: [...revisionIds, id],
          versions: Object.fromEntries([...revisions, instruction].filter(({ version }) => version)
            .map((doc) => [doc.id, doc.version])),
          change_impact: { old_revision_id: oldRevision, new_revision_id: newRevision, instruction_id: id },
        };
        addResult(await runScenario(request, (progress) => noteProgress(progress, prefix)), resultScenario, request);
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        addMessage(error.message, 'assistant', resultScenario.name, scenario.color);
      }
    }
  }

  async function runChat(text) {
    const messages = [...recentChatContext(), { role: 'user', content: text }];
    const preview = messages.map(({ role, content }) => (role === 'user' ? 'Вы: ' : 'DeepSeek: ') + content).join('\n\n');
    if (!await approveTransfer('Отправить в DeepSeek эти сообщения?\n\n' + preview)) return;
    setPhase('Жду ответ DeepSeek…');
    const reply = await sendChat(messages);
    if (!reply.text?.trim()) throw new Error('DeepSeek вернул пустой ответ.');
    editorInput.value = '';
    addMessage(text, 'user', 'Чат с DeepSeek', '', { generalChat: true });
    addMessage(reply.text, 'assistant', 'DeepSeek', '', { generalChat: true });
  }

  async function assistSearch(request, sources, initialText = '') {
    setPhase('Подтвердите отправку в DeepSeek…');
    const next = await approveSearchModel(request, sources, initialText);
    if (!next) return;
    setPhase('DeepSeek анализирует вопрос…');
    const run = await runScenario(next, noteProgress);
    const issue = searchModelIssue(run.result);
    if (issue) addMessage(issue, 'assistant', 'DeepSeek');
    else addResult(run, { name: 'DeepSeek' }, next);
  }

  async function submitFullCheck(scenario, documents, query, categories, categoryLabels, instruction) {
    const pdfs = documents.filter(({ format }) => format === 'pdf');
    const ready = pdfs.filter(({ version }) => version);
    if (!ready.length) throw new Error(pdfs[0]?.reason || 'Версия PDF недоступна.');
    const preview = [
      'DeepSeek получит весь доступный извлечённый текст перечисленных версий PDF, номера страниц и идентификаторы фрагментов. Каждый PDF проверяется отдельно.',
      ready.map((doc) => documentLabel(doc) + '\nВерсия: ' + doc.version).join('\n\n'),
      categories.length && 'Проверки: ' + categories.map((key) => categoryLabels[key]).join(', '),
      query && 'Запрос: ' + query,
      instruction && 'Инструкция сценария: ' + instruction,
    ].filter(Boolean).join('\n\n');
    if (!await approveTransfer(preview, ready.length === 1 ? ready[0].original_url : undefined)) return;

    editorInput.value = '';
    addMessage(query, 'user', scenario.name, scenario.color, {
      attachments: pdfs.map((doc) => ({ id: doc.id, title: documentLabel(doc), format: doc.format, original_url: doc.original_url })),
    });
    for (const doc of pdfs.filter(({ version }) => !version)) {
      addMessage(documentLabel(doc) + ' · ' + (doc.reason || 'Версия PDF недоступна.'), 'assistant', scenario.name, scenario.color);
    }
    queueChecks(scenario, ready.map((doc) => ({
      document: { id: doc.id, title: documentLabel(doc) },
      request: {
        scenario_id: 'full_ai', query, document_ids: [doc.id], versions: { [doc.id]: doc.version },
        permissions: { allow_model: true, full_text: { document_id: doc.id, version: doc.version, approved: true } },
        ...(categories.length && { parameters: [{ id: 'full_ai', categories }] }),
      },
    })));
    clearAttachments();
  }

  async function run() {
    if (isUnavailable() || inputIssue()) return;
    const { documents, mentionIds, summaryFormat, selectedCategories, fullCategories } = readComposer();
    submittedDocumentNames = Object.fromEntries(documents.map((doc) => [doc.id, documentLabel(doc)]));
    const text = editorInput.hidden ? '' : editorInput.value.trim();
    const scenario = currentScenario();
    const id = currentId();
    if (/(?:^|\s)[$@][\p{L}\d_-]*(?:\s|$)/u.test(text)) {
      notice('Выберите сценарий через $ или документ через @ из подсказок.');
      return;
    }
    const followUp = id === 'search' && shortDeadlineQuestion.test(text)
      ? deadlineFollowUp(text, latestAssistantMessage(), scope())
      : null;
    if (followUp && !followUp.document) {
      notice('Уточните, по какому документу проверить срок. Можно указать файл через @.');
      return;
    }
    hidePicker();
    setBusy(true);
    try {
      if (id === 'chat') { await runChat(text); return; }
      if (id === 'change_impact') {
        await runImpactBatch(scenario);
        return;
      }
      if (id === 'search' && !documents.length) {
        noteProgress();
        const reply = await searchLibrary(text, false);
        editorInput.value = '';
        addMessage(text, 'user', scenario.name, scenario.color);
        addMessage(reply.message, 'assistant', scenario.name, scenario.color, { libraryResult: { ...reply, query: text } });
        if (canUseModel()) {
          const localRequest = await librarySourcesRequest(reply, text);
          const local = localRequest ? await runScenario(localRequest, noteProgress) : null;
          await assistSearch(localRequest, local?.result.sources || [], text);
        }
        return;
      }

      const spec = workflow.get(id);
      const document_ids = documents.map(({ id }) => id);
      const searchMentions = id === 'search' ? (followUp ? [followUp.document.id] : mentionIds) : [];
      const selected = searchMentions.length ? documents.filter((doc) => searchMentions.includes(doc.id)) : scope();
      const eligible = selected.filter(accepts);
      const scopedIds = new Set(selected.map(({ id }) => id));
      await waitForFiles(eligible.filter(({ format }) => format === 'pdf').map(({ id }) => id),
        'Распознаю PDF перед ответом…');
      const refreshed = await freshDocuments(document_ids);
      replaceDocuments(refreshed);
      const scoped = refreshed.filter(({ id }) => scopedIds.has(id));
      if (followUp && !scoped[0]?.version) {
        throw new Error('Документ из предыдущего ответа больше недоступен. Прикрепите его заново.');
      }
      const permissions = {};
      let query = id === 'summary' && summaryFormat === 'tasks' ? [tasksPrompt, text].filter(Boolean).join('\n\n') : followUp?.query || text;
      if (id === 'search' && /^\d[\p{L}\d/-]*$/u.test(query) && !/^\d{4}-\d{2}-\d{2}$/.test(query)) query = '№' + query;
      if (query.length > 4000) throw new Error('Сократите запрос с учётом настроек выбранного сценария до 4000 символов.');
      const categories = id === 'full_ai' ? selectedCategories ?? Object.keys(fullCategories) : [];
      if (id === 'full_ai') {
        await submitFullCheck(scenario, scoped, query, categories, fullCategories, spec.draft.instruction);
        return;
      }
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
      const request = {
        scenario_id: id, query, document_ids, mention_ids: searchMentions, permissions,
        versions: Object.fromEntries(scoped.filter(({ version }) => version).map((doc) => [doc.id, doc.version])),
      };
      if (!editorInput.hidden) editorInput.value = '';
      const attachments = refreshed.map((doc) => ({ id: doc.id, title: documentLabel(doc), format: doc.format, original_url: doc.original_url }));
      const title = scenario.name + (id === 'summary' && summaryFormat === 'tasks' ? ' · Таблица поручений' : '');
      addMessage(text, 'user', title, scenario.color, { attachments });
      if (id !== 'package') clearAttachments();
      noteProgress();
      const run = await runScenario(request, noteProgress);
      addResult(run, scenario, request);
      if (id === 'search' && canUseModel() && run.state === 'completed') {
        await assistSearch(request, run.result.sources || []);
      }
    } catch (error) {
      if (error.name === 'AbortError') notice('Ожидание остановлено. Распознавание файлов продолжается.');
      else addMessage(error.message, 'assistant', 'Докозавр', scenario?.color);
    } finally {
      setBusy(false);
      refreshRecognition();
    }
  }

  return { run, sendExcerpt, stopOcrWait: () => recognitionWait?.abort() };
}
