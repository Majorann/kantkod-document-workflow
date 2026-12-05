import { getScenarioRun, isFinalRun, startScenario } from "./dokozavr-api.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function progressLabel(progress) {
  const phases = {
    extracting: 'Извлекаю текст', blocks: 'Проверяю блоки в ИИ Ассистент',
    cross_check: 'Сверяю между блоками', local: 'Обрабатываю документы', queued: 'Ожидаю запуска',
  };
  const label = phases[progress?.phase] || 'Обрабатываю документы';
  return progress?.total ? `${label} · ${progress.completed} / ${progress.total}` : label;
}

export function createDocumentChecks({ addMessage, pendingChecks, readCheck, updateCheck }) {
  let worker = Promise.resolve();

  async function check(key, { pendingCheck, documentNames }) {
    const { request } = pendingCheck;
    const title = documentNames[request.document_ids[0]];
    let { runId } = pendingCheck;
    let lastStatus;
    function status(label, extra = {}) {
      if (label === lastStatus && !Object.keys(extra).length) return;
      lastStatus = label;
      updateCheck(key, { text: `${title} · ${label}`, pendingCheck: { ...pendingCheck, runId, ...extra } });
    }
    try {
      let run;
      if (!runId) {
        if (pendingCheck.starting) {
          throw new Error('Подтверждение запуска потеряно. Проверьте файл повторно при необходимости.');
        }
        status('Думаю…', { starting: true });
        run = await startScenario(request);
        runId = run.id;
        status('Думаю…', { starting: false });
      }
      while (!run || !isFinalRun(run)) {
        try {
          run = await getScenarioRun(runId);
        } catch (error) {
          if (error.status && error.status < 500) throw error;
          status('Связь с сервером прервалась. Восстанавливаю статус…');
          await wait(3000);
          continue;
        }
        if (!isFinalRun(run)) {
          status('Думаю…');
          await wait(1000);
        }
      }
      const { result, state } = run;
      const text = result?.summary?.trim() || result?.markdown?.trim();
      if (!text) throw new Error('Ответ пуст. Нужна ручная сверка.');
      updateCheck(key, { pendingCheck: null, request, text, result, runState: state });
    } catch (error) {
      updateCheck(key, { pendingCheck: null, text: `${title} · ${error.message}` });
    }
  }

  async function processChecks() {
    for (const [key] of pendingChecks()) {
      const message = readCheck(key);
      if (message?.pendingCheck) await check(key, message);
    }
  }

  function resumeChecks() {
    if (!pendingChecks().length) return;
    // A second tab can display the same history while this tab owns submissions.
    worker = worker.then(() => navigator.locks
      ? navigator.locks.request('dokozavr.document-checks', processChecks)
      : processChecks());
  }

  function queueChecks(scenario, checks) {
    for (const { document, request } of checks) {
      addMessage(`${document.title} · В очереди`, 'assistant', scenario.name, scenario.color, {
        pendingCheck: { request }, documentNames: { [document.id]: document.title },
      });
    }
    resumeChecks();
  }

  return { queueChecks, resumeChecks };
}
