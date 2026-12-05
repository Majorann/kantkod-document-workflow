export const impactRoles = [
  ["old_revision_id", "Старая редакция"],
  ["new_revision_id", "Новая редакция"],
  ["instruction_id", "Связанная инструкция"],
];

export const tasksPrompt = "Таблица поручений. Собери явно указанные поручения, ответственных и сроки. "
  + "Для каждой строки приведи точную цитату. Если ответственный или срок отсутствует, отметь пропуск.";

export function locationLabel({ location, format }) {
  if (!location) return "Источник";
  if (location.kind === "pdf") return `PDF · стр. ${location.page}`;
  if (location.kind === "xlsx") return `XLSX · ${location.sheet}!${location.cell}`;
  if (location.kind === "text" || location.kind === "image") {
    const address = `строка ${location.line}` + (location.column > 1 ? `, позиция ${location.column}` : "");
    return location.kind === "image" ? `OCR ${location.engine === "deepseek" ? "ИИ Ассистент" : "Windows"} · ${address}`
      : [format?.toUpperCase(), address].filter(Boolean).join(" · ");
  }
  const element = { paragraph: "абзац", heading: "заголовок", table_cell: "ячейка таблицы" }[location.element];
  return `DOCX · раздел ${location.section}, ${element} ${location.block_path.join(".")}`;
}
