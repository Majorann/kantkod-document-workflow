import React from "react";

const statuses = {
  not_indexed: { label: "Нет данных OCR", icon: "M8 12h8" },
  no_text: { label: "Текст не найден", icon: "M12 7v5m0 4h.01" },
  indexed: { label: "Текст доступен", icon: "m7 12 3 3 7-7" },
};

export function documentTextCoverage(document, includeProcessed = false) {
  if (document.ocr_status === "not_indexed") return "";
  const count = `Страниц с текстом: ${document.indexed_pages.length}`;
  return includeProcessed ? `${count} из ${document.ocr_processed_pages} обработанных` : count;
}

export function DocumentStatus({ document, compact = false, inventory = false }) {
  const status = document.ocr_status;
  const details = statuses[status];
  if (!details) return null;

  const counts = inventory ? "" : documentTextCoverage(document);
  const label = inventory && status === "not_indexed" ? "Не распознан"
    : inventory && status === "indexed" ? "Готов к поиску" : details.label;
  const description = counts ? `${label}. ${counts}` : label;

  return (
    <span className="document-status" data-status={status} title={description}
      role={compact ? "img" : undefined} aria-label={compact ? description : undefined}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
        strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d={details.icon} />
      </svg>
      {!compact && <span>{label}{counts && ` · ${counts}`}</span>}
    </span>
  );
}
