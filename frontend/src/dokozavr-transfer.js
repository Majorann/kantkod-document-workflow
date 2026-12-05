import { $ } from "./dokozavr-dom.js";

export function approveTransfer(preview, originalUrl, image = false) {
  const dialog = $('transfer-consent');
  $('transfer-preview').textContent = preview;
  const original = $('transfer-original');
  const thumbnail = $('transfer-image');
  original.hidden = !originalUrl?.startsWith('/api/v1/scenarios/documents/');
  if (!original.hidden) original.href = originalUrl;
  original.textContent = image ? 'Открыть изображение этой версии' : 'Открыть PDF этой версии';
  thumbnail.hidden = !image || original.hidden;
  if (!thumbnail.hidden) thumbnail.src = original.href;
  else thumbnail.removeAttribute('src');
  dialog.returnValue = 'cancel';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      thumbnail.removeAttribute('src');
      resolve(dialog.returnValue === 'approve');
    }, { once: true });
    dialog.showModal();
  });
}
