from difflib import SequenceMatcher
from typing import Literal

from pydantic import BaseModel

from .library import Document
from .ocr import pdf_page_count


class RevisionLine(BaseModel):
    page: int
    text: str


class RevisionChange(BaseModel):
    kind: Literal["replace", "delete", "insert"]
    before: list[RevisionLine]
    after: list[RevisionLine]


class RevisionComparison(BaseModel):
    changes: list[RevisionChange]


def revision_lines(document: Document) -> list[RevisionLine]:
    if not document.ocr:
        raise ValueError(f"Нет OCR для документа «{document.entry.title}».")
    pages = sorted(document.ocr.pages, key=lambda page: page.number)
    if [page.number for page in pages] != list(range(1, pdf_page_count(document.path) + 1)):
        raise ValueError(f"OCR охватывает не все страницы документа «{document.entry.title}».")
    lines = []
    for page in pages:
        content = [part.text for part in page.fragments if part.text.strip()]
        if not content:
            raise ValueError(f"Нет текста на странице PDF {page.number} документа «{document.entry.title}».")
        lines.extend(RevisionLine(page=page.number, text=text) for text in content)
    if len(lines) > 6000 or sum(len(line.text) for line in lines) > 400_000:
        raise ValueError("Размер документа превышает лимит сравнения.")
    return lines


def compare_revisions(old: Document, new: Document) -> RevisionComparison:
    before, after = revision_lines(old), revision_lines(new)
    matching = SequenceMatcher(
        None, [" ".join(line.text.split()) for line in before], [" ".join(line.text.split()) for line in after],
    )
    return RevisionComparison(changes=[
        RevisionChange(kind=kind, before=before[start:stop], after=after[begin:end])
        for kind, start, stop, begin, end in matching.get_opcodes() if kind != "equal"
    ])
