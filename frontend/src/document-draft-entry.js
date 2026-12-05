const draftCommand = /^(?:(?:пожалуйста|давай(?:те)?|можешь|можете|нужно|надо)[,\s]+)?(?:созда(?:й(?:те)?|ть|дим)|подготов(?:ь(?:те)?|ить|им)|состав(?:ь(?:те)?|ить|им)|оформ(?:и(?:те)?|ить|им)|сдела(?:й(?:те)?|ть|ем)|заполн(?:и(?:те)?|ить|им)|сгенериру(?:й(?:те)?|ем)|сгенерировать)(?:[,\s]+пожалуйста,?)?\s+/iu;
const draftTarget = /^(?:(?:нов\p{L}*|служебн\p{L}*|сопроводительн\p{L}*|официальн\p{L}*|такой\s+же|тот\s+же)\s+)*(?:docx|word|документ\p{L}*|бланк\p{L}*|шаблон\p{L}*|черновик\p{L}*|проект\p{L}*|постановлени\p{L}*|распоряжени\p{L}*|приказ\p{L}*|указ\p{L}*|протокол\p{L}*|письм\p{L}*|записк\p{L}*|справк\p{L}*|акт[аеуы]?|по\s+(?:(?:этому|этим|прикрепл[её]нн\p{L}*)\s+)?pdf)(?![\p{L}\p{N}])/iu;
const draftFromContext = /\bpdf\b|(?:^|[^\p{L}])(?:по\s+найденн\p{L}*|на\s+основе\s+(?:найденн\p{L}*|ответа|этих\s+источников)|по\s+этим\s+источникам)/iu;

export function isDocumentDraftRequest(text) {
  const phrase = text.trim();
  const command = draftCommand.exec(phrase);
  return Boolean(command && (draftTarget.test(phrase.slice(command[0].length)) || /\bdocx\b/iu.test(phrase)));
}

export function isDownloadableDraftRequest(text) {
  const phrase = text.trim();
  const command = draftCommand.exec(phrase);
  return Boolean(command && (isDocumentDraftRequest(phrase) ||
    /^(?:(?:пример|образец|набросок)\s+)?(?:тз|техническ\p{L}+\s+задани\p{L}+)(?![\p{L}\p{N}])/iu
      .test(phrase.slice(command[0].length))));
}

export function draftReferenceNumber(brief) {
  const references = brief.matchAll(/(?:^|[^\p{L}])(?:по|на\s+основании|на\s+основе|с\s+уч[её]том)\s+(?:[\p{L}-]+\s+){0,4}(№\s*\d[\p{L}\d/-]*)/giu);
  const numbers = [...new Set([...references].map((match) => match[1].replace(/\s/gu, "")))];
  return numbers.length === 1 ? numbers[0] : null;
}

export function resultDraftSources(result, libraryResult) {
  const sources = result?.sources ?? [];
  return [
    ...sources.map(({ id, document_id, title, version, location, quote }) => ({
      id: document_id, title, version, sourceId: id, page: location?.page, quote,
    })),
    ...(libraryResult?.evidence ?? []).map(({ document_id, title, page, quote }) => ({
      id: document_id, title, page, quote,
    })),
    ...(libraryResult?.documents ?? []),
  ];
}

export function composerDraftSources(documents, mentionIds, brief, previousResult, previousLibraryResult) {
  if (documents.length) {
    return documents.filter(({ id }) => !mentionIds.length || mentionIds.includes(id))
      .map((file) => ({ ...file, waitForOcr: file.format === "pdf" }));
  }
  return draftFromContext.test(brief) ? resultDraftSources(previousResult, previousLibraryResult) : [];
}

export async function openDocumentDraft(sources = [], trigger = document.activeElement, brief = "") {
  const existing = document.getElementById("document-draft-dialog");
  if (existing?.open) return;
  const dialog = existing ?? document.createElement("dialog");
  dialog.id = "document-draft-dialog";
  dialog.className = "document-draft-dialog";
  dialog.setAttribute("aria-label", "Создать документ");
  const loading = document.createElement("p");
  loading.setAttribute("role", "status");
  loading.textContent = "Загружаю форму…";
  dialog.replaceChildren(loading);
  if (!existing) document.body.append(dialog);
  dialog.showModal();
  const controller = new AbortController();
  dialog.addEventListener("close", () => {
    controller.abort();
    dialog.remove();
    if (trigger?.isConnected) trigger.focus();
  }, { once: true });

  try {
    const { mountDocumentDraft } = await import("./document-draft-dialog.jsx");
    if (dialog.open) mountDocumentDraft(dialog, sources, brief, controller.signal);
  } catch {
    loading.textContent = "Не удалось открыть форму. Закройте её клавишей Esc и попробуйте ещё раз.";
  }
}
