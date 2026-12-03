import hashlib
import os
from dataclasses import dataclass
from datetime import date as Date
from functools import lru_cache
from pathlib import Path
from typing import Literal, Optional

from pydantic import BaseModel, Field, TypeAdapter

from .ocr import ROOT, DocumentOcr


class LibraryEntry(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    title: str = Field(min_length=1)
    number: Optional[str] = None
    date: Optional[Date] = None
    pdf: Path
    ocr: Optional[Path] = None
    appendix_check: Optional[Path] = None
    attachment_of: Optional[str] = None
    approved_fragment_ids: frozenset[str] = frozenset()


class DocumentCard(BaseModel):
    id: str
    title: str
    number: Optional[str]
    date: Optional[Date]
    pdf_url: str
    indexed_pages: list[int]
    ocr_status: Literal["not_indexed", "no_text", "indexed"]
    ocr_processed_pages: int


@dataclass(frozen=True)
class Document:
    entry: LibraryEntry
    path: Path
    ocr: Optional[DocumentOcr]

    def card(self) -> DocumentCard:
        processed_pages = len(self.ocr.pages) if self.ocr is not None else 0
        indexed_pages = [page.number for page in self.ocr.pages if page.fragments] if self.ocr else []
        if self.ocr is None:
            ocr_status = "not_indexed"
        else:
            ocr_status = "indexed" if indexed_pages else "no_text"
        return DocumentCard(
            id=self.entry.id,
            title=self.entry.title,
            number=self.entry.number,
            date=self.entry.date,
            pdf_url=f"/api/v1/library/{self.entry.id}/pdf",
            indexed_pages=indexed_pages,
            ocr_status=ocr_status,
            ocr_processed_pages=processed_pages,
        )


def load_library(manifest: Path) -> dict[str, Document]:
    if not manifest.is_file():
        return {}
    entries = TypeAdapter(list[LibraryEntry]).validate_json(manifest.read_text(encoding="utf-8-sig"))
    documents = {}
    for entry in entries:
        if entry.id in documents:
            raise ValueError(f"Повторяется ID документа {entry.id}.")
        pdf_path = (manifest.parent / entry.pdf).resolve()
        if not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf":
            raise ValueError(f"Недоступен PDF документа {entry.id}.")
        ocr = None
        if entry.ocr is not None:
            ocr_path = manifest.parent / entry.ocr
            ocr = DocumentOcr.model_validate_json(ocr_path.read_text(encoding="utf-8-sig"))
            digest = hashlib.sha256()
            with pdf_path.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != ocr.sha256:
                raise ValueError(f"Разбор OCR относится к другой версии PDF документа {entry.id}.")
        documents[entry.id] = Document(entry=entry, path=pdf_path, ocr=ocr)
    return documents


@lru_cache(maxsize=1)
def get_library() -> dict[str, Document]:
    return load_library(library_path())


def library_path() -> Path:
    return Path(os.getenv("KANTKOD_LIBRARY", str(ROOT / "local" / "library.json")))
