import re
from typing import Literal, Optional

from pydantic import BaseModel

from .document_search import DATE, Excerpt, document_date, make_excerpt
from .library import Document, DocumentCard


ATTACHMENT = re.compile(r"\bприложение\s*[:—–]\s*(.*)$", re.I)
KIND = r"приказ\w*|постановлени\w*|письм\w*|указ\w*|распоряжени\w*"
NUMBER = r"\d[\w/\-]*"
REFERENCE = re.compile(
    rf"\b(?P<kind>{KIND})\b(?:[ \t]+[а-яё]+){{0,8}}?[ \t]+"
    rf"(?:от\s+(?P<date_first>{DATE.pattern})\s*(?:(?:г\.|года)\s*)?№\s*(?P<number_last>{NUMBER})"
    rf"|№\s*(?P<number_first>{NUMBER})\s+от\s+(?P<date_last>{DATE.pattern}))",
    re.I,
)


class Relationship(BaseModel):
    kind: Literal["attachment", "reference"]
    status: Literal["matched", "unmatched", "ambiguous"]
    label: str
    message: str
    evidence: Excerpt
    document: Optional[DocumentCard] = None


def normalize_title(title: str) -> str:
    return " ".join(re.findall(r"\w+", title.casefold().replace("ё", "е")))


def kind_key(value: str) -> str:
    match = re.match(KIND, value, re.I)
    if not match:
        return ""
    return match[0].casefold()[:4]


def attachment_relationship(title: str, candidates: list[Document], evidence: Excerpt) -> Relationship:
    matching = [candidate for candidate in candidates if normalize_title(candidate.entry.title) == normalize_title(title)]
    if len(matching) == 1:
        return Relationship(
            kind="attachment", status="matched", label=title, message="Приложение найдено.",
            evidence=evidence, document=matching[0].card(),
        )
    if matching:
        return Relationship(
            kind="attachment", status="ambiguous", label=title, message="Подходят несколько файлов. Нужна ручная сверка.",
            evidence=evidence,
        )
    return Relationship(
        kind="attachment", status="unmatched", label=title,
        message="Приложение упомянуто, но не найдено среди загруженных файлов", evidence=evidence,
    )


def find_relationships(library: dict[str, Document], document: Document) -> list[Relationship]:
    if document.ocr is None:
        return []
    attachments = [other for other in library.values() if other.entry.attachment_of == document.entry.id]
    relationships = []
    for page in document.ocr.pages:
        for index, fragment in enumerate(page.fragments):
            window = page.fragments[index:index + 2]
            attachment = ATTACHMENT.search(fragment.text)
            if attachment:
                title = attachment[1].strip()
                if not title and len(window) > 1:
                    title = window[1].text.strip()
                if normalize_title(title):
                    source = [fragment] if attachment[1].strip() else window
                    relationships.append(
                        attachment_relationship(title, attachments, make_excerpt(document, page.number, source))
                    )

            combined = " ".join(line.text for line in window)
            for match in REFERENCE.finditer(combined):
                if match.start() >= len(fragment.text):
                    continue
                date_text = match["date_first"] or match["date_last"]
                number = match["number_first"] or match["number_last"]
                referred_date = document_date(date_text)
                if referred_date is None:
                    continue
                candidates = [
                    other for other in library.values()
                    if other.entry.id != document.entry.id
                    and (other.entry.number or "").casefold() == number.casefold()
                    and other.entry.date == referred_date
                    and kind_key(other.entry.title) == kind_key(match["kind"])
                ]
                evidence = make_excerpt(
                    document, page.number, [fragment] if match.end() <= len(fragment.text) else window,
                )
                if len(candidates) == 1:
                    relationships.append(Relationship(
                        kind="reference", status="matched", label=match[0], message="Связанный документ найден.",
                        evidence=evidence, document=candidates[0].card(),
                    ))
                elif candidates:
                    relationships.append(Relationship(
                        kind="reference", status="ambiguous", label=match[0],
                        message="У ссылки несколько совпадений по реквизитам. Нужна ручная сверка.", evidence=evidence,
                    ))
    return relationships
