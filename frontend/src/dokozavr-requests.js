import { downloadChatDraft, freshDocuments, getDocument, routeScenario, runScenario, sendChat, waitForRecognition } from "./dokozavr-api.js";
import { impactRoles, tasksPrompt } from "./scenario-fields.js";
import { approveSearchModel, searchModelIssue } from "./scenario-assisted-search.js";
import { progressLabel } from "./dokozavr-checks.js";
import { approveTransfer } from "./dokozavr-transfer.js";
import { isDownloadableDraftRequest } from "./document-draft-entry.js";

const instructionRole = impactRoles[2][0];
const shortDeadlineQuestion = /^(?:а\s+)?(?:для\s+)?(первичного|повторного)(?:\s+обращения)?[?!.]*$/iu;
const exportPrevious = /^(?:сформируй(?:те)?|оформи(?:те)?|сохрани(?:те)?|выгрузи(?:те)?)\s+(?:(?:это|ответ|текст)\s+)?в\s+(?:документ|word|docx)[.!?]*$/iu;
const rolePatterns = [
  /(?:^|[^а-яё])(?:стар(?:ая|ой|ую)|прежн(?:яя|ей|юю)|предыдущ(?:ая|ей|ую))(?![а-яё])/iu,
  /(?:^|[^а-яё])нов(?:ая|ой|ую)(?![а-яё])/iu,
  /(?:^|[^а-яё])инструкци[а-яё]*/iu,
];

function inferredRoles(documents, label) {
  const files = documents.filter(({ format }) => ["pdf", "docx"].includes(format));
  const groups = rolePatterns.map((pattern) => files.filter((doc) => pattern.test(label(doc))));
  const all = groups.flat();
  if (groups[0].length !== 1 || groups[1].length !== 1 || !groups[2].length
      || new Set(all.map(({ id }) => id)).size !== files.length || all.length !== files.length) return null;
  return Object.fromEntries(impactRoles.map(([role], index) => [role, groups[index]]));
}

function deadlineFollowUp(text, previous, scope) {
  const match = shortDeadlineQuestion.exec(text);
  if (!match) return null;
  const finding = previous?.result?.findings?.find(({ code, status }) => code === 'verified_reply_deadline' && status === 'confirmed');
  const source = previous?.result?.sources?.find(({ id }) => id === finding?.source_ids[0]);
  const sameDocument = scope.find(({ id }) => id === source?.document_id);
  const document = sameDocument ?? (scope.length === 1 ? scope[0] : null);
  return {
    document, source,
    query: `Какой срок подготовки ответа на ${match[1].toLowerCase() === 'первичного' ? 'первичное' : 'повторное'} обращение?`,
  };
}

export function createRequests({
  addMessage, latestAssistantMessage, recentChatContext, canUseModel, currentId, currentScenario, documentLabel, editorInput,
  hidePicker, inputIssue, isUnavailable, notice, readComposer, refreshRecognition,
  replaceDocuments, clearAttachments, resetScenario, roleFiles, scope, setBusy, setPhase, setOcrWaiting, showOcr, showChatThinking,
  workflow, queueChecks,
}) {
  let recognitionWait;
  let submittedDocumentNames = {};

  async function waitForFiles(ids, label) {
    recognitionWait = new AbortController();
    try {
      await waitForRecognition(ids, (status) => {
        showOcr(status);
        setOcrWaiting(true);
        const progress = ids.includes(status.active_id) && status.progress;
        setPhase(progress ? `${label} ${progress.completed} из ${progress.total} стр.` : label);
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
    setBusy(true);
    try {
      noteProgress();
      const next = { ...request, permissions: { allow_model: true, excerpt_ids: sources.map(({ id }) => id) } };
      const run = await runScenario(next, noteProgress);
      const modelUse = run.result.ai || [];
      const refusal = modelUse.find(({ state }) => state === 'declined' || state === 'unavailable');
      if (refusal && !modelUse.some(({ requests_attempted }) => requests_attempted > 0)) {
        const unverified = run.result.limitations?.some(({ code }) => code === 'excerpts_not_approved');
        const message = unverified
          ? 'Выбранные выдержки не отправлены. Не удалось подтвердить их в текущих версиях документов.'
          : refusal.reason || 'Выдержки не отправлены. Проверьте доступность документов и ИИ Ассистента.';
        addMessage(message, 'assistant', 'ИИ Ассистент');
      } else {
        addResult(run, { name: 'ИИ Ассистент' }, next);
      }
    } catch (error) {
      addMessage(error.message, 'assistant', 'ИИ Ассистент');
    } finally {
      setBusy(false);
    }
  }

  async function runImpactBatch(scenario, filesForRole = roleFiles, scenarioTag) {
    const [oldRevision, newRevision] = impactRoles.map(([role]) => filesForRole(role)[0].id);
    const instructions = filesForRole(instructionRole);
    const uploaded = new Map(readComposer().documents.map((doc) => [doc.id, doc]));
    const name = (id) => documentLabel(uploaded.get(id));
    const lines = impactRoles.flatMap(([role, label]) => filesForRole(role).map(({ id }) => label + ' · ' + name(id)));
    addMessage([editorInput.value.trim(), ...lines].filter(Boolean).join('\n'), 'user', scenario.name, scenario.color, { scenarioTag, attachments: readComposer().documents.map((doc) => ({ id: doc.id, title: documentLabel(doc), format: doc.format, original_url: doc.original_url })) });
    editorInput.value = '';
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
    if (!canUseModel()) throw new Error('ИИ Ассистент недоступен. Проверьте подключение DeepSeek.');
    const messages = [...recentChatContext(), { role: 'user', content: text }];
    editorInput.value = '';
    addMessage(text, 'user', 'Чат с ИИ Ассистентом', '', { generalChat: true, skipModelTitle: true });
    const hideThinking = showChatThinking();
    let reply;
    try {
      reply = await sendChat(messages);
    } finally {
      hideThinking();
    }
    if (!reply.text?.trim()) throw new Error('ИИ Ассистент вернул пустой ответ.');
    addMessage(reply.text, 'assistant', 'ИИ Ассистент', '', {
      generalChat: true,
      downloadableDraft: isDownloadableDraftRequest(text),
    });
  }

  async function assistSearch(request, sources) {
    setPhase('Думаю…');
    const next = await approveSearchModel(request, sources);
    if (!next) return;
    setPhase('ИИ Ассистент анализирует вопрос…');
    const run = await runScenario(next, noteProgress);
    const issue = searchModelIssue(run.result);
    if (issue) addMessage(issue, 'assistant', 'ИИ Ассистент');
    else addResult(run, { name: 'ИИ Ассистент' }, next);
  }

  async function submitFullCheck(scenario, documents, query, categories, scenarioTag) {
    const pdfs = documents.filter(({ format }) => format === 'pdf');
    const ready = pdfs.filter(({ version }) => version);
    if (!ready.length) throw new Error(pdfs[0]?.reason || 'Версия PDF недоступна.');

    const names = ready.map(documentLabel).join('\n');
    if (!await approveTransfer('Для полной проверки DeepSeek получит весь доступный текст этих версий PDF.\n\n' + names,
      ready.length === 1 ? ready[0].original_url : undefined)) return;
    editorInput.value = '';
    addMessage(query, 'user', scenario.name, scenario.color, {
      scenarioTag,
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
    return true;
  }

  async function run() {
    if (isUnavailable() || inputIssue()) return;
    const { documents: attached, mentionIds, summaryFormat, selectedCategories, fullCategories, selected: explicit, scenarioTag } = readComposer();
    let documents = attached;
    submittedDocumentNames = Object.fromEntries(documents.map((doc) => [doc.id, documentLabel(doc)]));
    const text = editorInput.hidden ? '' : editorInput.value.trim();
    let id = scenarioTag || (!explicit && !documents.length ? 'chat' : currentId());
    let scenario = currentScenario(id);
    if (/(?:^|\s)[$@][\p{L}\d_-]*(?:\s|$)/u.test(text)) {
      notice('Выберите сценарий через $ или документ через @ из подсказок.');
      return;
    }
    hidePicker();
    setBusy(true);
    try {
      if (!scenarioTag && !explicit && exportPrevious.test(text)) {
        const previous = latestAssistantMessage();
        const draftText = previous?.draftText || (previous?.generalChat && previous.text);
        if (!draftText?.trim()) throw new Error('Сначала получите в чате текст, который нужно сохранить в Word.');
        editorInput.value = '';
        addMessage(text, 'user', '', '', { skipModelTitle: true });
        await downloadChatDraft(draftText);
        addMessage('Документ Word готов.', 'assistant', '', '', { draftText });
        return;
      }
      if (!explicit && !scenarioTag && documents.length) {
        setPhase('Определяю задачу…');
        const formats = documents.map(({ format }) => format);
        let route = await routeScenario(text, formats);
        if (route.uncertain && canUseModel() && text.length <= 2000 && await approveTransfer(
          'DeepSeek может выбрать сценарий. Отправить только текст вашего запроса, без вложений?\n\n' + text,
        )) route = await routeScenario(text, formats, true);
        id = route.scenario_id;
        scenario = currentScenario(id);
      }
      const sentTag = scenarioTag ? scenario?.name : undefined;
      const followUp = (id === 'search' || (!explicit && !scenarioTag && id === 'chat')) && shortDeadlineQuestion.test(text)
        ? deadlineFollowUp(text, latestAssistantMessage(), scope())
        : null;
      if (followUp?.source && !documents.length) {
        const doc = await getDocument(followUp.source.document_id);
        if (doc.version !== followUp.source.version) throw new Error('Документ из предыдущего ответа изменился. Прикрепите актуальную версию.');
        documents = [doc];
        followUp.document = doc;
        id = 'search';
        scenario = currentScenario(id);
      }
      if (id === 'search' && followUp && !followUp.document) {
        notice('Уточните, по какому документу проверить срок. Можно указать файл через @.');
        return;
      }
      if (id === 'chat') {
        await runChat(text);
        resetScenario();
        return;
      }
      const spec = workflow.get(id);
      if (!spec?.available) throw new Error(spec?.unavailable_reasons?.join(' ') || 'Сценарий недоступен.');
      if (id === 'change_impact') {
        const roles = explicit ? null : inferredRoles(documents, documentLabel);
        if (!explicit && (!roles || mentionIds.length)) {
          throw new Error('Для сверки нужны старая и новая редакции и инструкция. Укажите роли в названиях файлов или выберите «Сверка срока».');
        }
        await runImpactBatch(scenario, roles ? (role) => roles[role] : roleFiles, sentTag);
        resetScenario();
        return;
      }
      const document_ids = documents.map(({ id }) => id);
      const searchMentions = followUp ? [followUp.document.id] : mentionIds;
      const selected = searchMentions.length ? documents.filter((doc) => searchMentions.includes(doc.id)) : scope();
      const eligible = selected.filter(({ format }) => spec.draft.formats.includes(format));
      if (eligible.length < spec.min_documents) throw new Error(
        spec.draft.formats.length === 1 ? 'Для этого запроса прикрепите PDF.' : 'Для этого запроса прикрепите документ.',
      );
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
      const taskTable = id === 'summary' && ((explicit === 'summary' && summaryFormat === 'tasks')
        || /(?:^|\s)таблиц[а-яё]*\s+поручен/iu.test(text));
      let query = taskTable ? [tasksPrompt, text].filter(Boolean).join('\n\n') : followUp?.query || text;
      if (id === 'search' && /^\d[\p{L}\d/-]*$/u.test(query) && !/^\d{4}-\d{2}-\d{2}$/.test(query)) query = '№' + query;
      if (query.length > 4000) throw new Error('Сократите запрос с учётом настроек выбранного сценария до 4000 символов.');
      const categories = id === 'full_ai' ? (explicit === 'full_ai' ? selectedCategories : null) ?? Object.keys(fullCategories) : [];
      if (id === 'full_ai') {
        if (await submitFullCheck(scenario, scoped, query, categories, sentTag)) resetScenario();
        return;
      }
      if (spec.operations.some((operation) => operation.id === 'full_ai')) {
        const pdf = scoped.find(({ format }) => format === 'pdf');
        if (!pdf?.version) throw new Error(pdf?.reason || 'Версия PDF недоступна.');
        if (!await approveTransfer('DeepSeek получит весь доступный текст PDF «' + documentLabel(pdf) + '».',
          pdf.original_url)) return;
        permissions.allow_model = true;
        permissions.full_text = { document_id: pdf.id, version: pdf.version, approved: true };
      }
      const request = {
        scenario_id: id, query, document_ids, mention_ids: searchMentions, permissions,
        versions: Object.fromEntries(scoped.filter(({ version }) => version).map((doc) => [doc.id, doc.version])),
      };
      if (!editorInput.hidden) editorInput.value = '';
      const attachments = refreshed.map((doc) => ({ id: doc.id, title: documentLabel(doc), format: doc.format, original_url: doc.original_url }));
      const title = scenario.name + (taskTable ? ' · Таблица поручений' : '');
      addMessage(text, 'user', title, scenario.color, { attachments, scenarioTag: sentTag });
      if (id !== 'package') clearAttachments();
      noteProgress();
      const run = await runScenario(request, noteProgress);
      addResult(run, scenario, request);
      const answeredLocally = id === 'search' && run.result.findings?.some(({ code, status }) =>
        status === 'confirmed' && ['verified_reply_deadline', 'verified_act_heading'].includes(code));
      if (['search', 'summary', 'consultation'].includes(id) && canUseModel() && run.state === 'completed' && !answeredLocally) {
        await assistSearch(request, run.result.sources || []);
      }
      resetScenario();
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
