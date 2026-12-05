import { $ } from "./dokozavr-dom.js";

export function approveTransfer(preview) {
  const dialog = $('transfer-consent');
  $('transfer-preview').textContent = preview;
  dialog.returnValue = 'cancel';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'approve'), { once: true });
    dialog.showModal();
  });
}
