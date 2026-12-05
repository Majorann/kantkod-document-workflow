import "./scenario-web-search.css";

export function confirmAssistedSearch({ initialText = "", question = "", excerpts = [], allowPublic = true }) {
  const dialog = document.createElement("dialog");
  dialog.className = "public-search-dialog";
  const heading = "Поиск с DeepSeek";
  dialog.setAttribute("aria-label", heading);
  const form = document.createElement("form");
  form.method = "dialog";
  const title = document.createElement("h2");
  title.textContent = heading;
  const label = document.createElement("label");
  label.textContent = excerpts.length ? "Публичный запрос для интернета (необязательно)" : "Публичный запрос";
  const input = document.createElement("textarea");
  input.rows = 3;
  input.maxLength = 1000;
  input.required = !excerpts.length;
  input.autofocus = !excerpts.length;
  if (initialText.length <= input.maxLength && !initialText.includes("@")) input.value = initialText;
  label.append(input);
  const note = document.createElement("p");
  note.textContent = excerpts.length
    ? allowPublic
      ? "DeepSeek получит вопрос и показанные выдержки. Если понадобятся открытые источники, DeepSeek сможет использовать для поиска только публичный запрос."
      : "DeepSeek получит вопрос и показанные выдержки."
    : "DeepSeek получит этот публичный запрос и решит, нужно ли искать в интернете.";
  const actions = document.createElement("div");
  const cancel = document.createElement("button");
  cancel.value = "cancel";
  cancel.formNoValidate = true;
  cancel.textContent = "Оставить локальный ответ";
  const confirm = document.createElement("button");
  confirm.value = "confirm";
  confirm.textContent = "Отправить в DeepSeek";
  actions.append(cancel, confirm);
  form.append(title);
  if (excerpts.length) {
    const preview = document.createElement("pre");
    preview.tabIndex = 0;
    preview.textContent = ["Вопрос: " + question, ...excerpts.map(({ title, quote }) => "«" + title + "»\n" + quote)].join("\n\n");
    form.append(preview);
  }
  if (allowPublic) form.append(label);
  form.append(note, actions);
  dialog.append(form);
  document.body.append(dialog);
  form.addEventListener("submit", (event) => {
    if (event.submitter === cancel) return;
    const query = input.value.trim();
    if ((query || excerpts.length) && !query.includes("@") && query.length <= input.maxLength) return;
    event.preventDefault();
    input.setCustomValidity("Введите публичный запрос без символа @.");
    input.reportValidity();
  });
  input.addEventListener("input", () => input.setCustomValidity(""));
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => {
      const query = dialog.returnValue === "confirm" ? input.value.trim() : null;
      dialog.remove();
      resolve(query);
    }, { once: true });
    dialog.showModal();
  });
}
