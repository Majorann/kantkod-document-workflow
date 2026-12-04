import hashlib
import os
from dataclasses import dataclass, replace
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


def read_entries(manifest: Path) -> dict[str, LibraryEntry]:
    if not manifest.is_file():
        return {}
    entries = TypeAdapter(list[LibraryEntry]).validate_json(manifest.read_text(encoding="utf-8-sig"))
    result = {}
    for entry in entries:
        if entry.id in result:
            raise ValueError(f"Повторяется ID документа {entry.id}.")
        result[entry.id] = entry
    return result


def entry_document(manifest: Path, entry: LibraryEntry, *, with_ocr=True, allow_unavailable=False) -> Document:
    pdf_path = (manifest.parent / entry.pdf).resolve()
    if not allow_unavailable and (not pdf_path.is_file() or pdf_path.suffix.lower() != ".pdf"):
        raise ValueError(f"Недоступен PDF документа {entry.id}.")
    ocr = None
    if with_ocr and entry.ocr is not None:
        ocr_path = manifest.parent / entry.ocr
        if allow_unavailable:
            try:
                ocr_file, pdf_file = ocr_path.stat(), pdf_path.stat()
                stamp = (ocr_file.st_mtime_ns, ocr_file.st_size, pdf_file.st_mtime_ns, pdf_file.st_size)
                ocr = read_generated_ocr(ocr_path, pdf_path, stamp)
            except OSError:
                pass
        else:
            ocr = DocumentOcr.model_validate_json(ocr_path.read_text(encoding="utf-8-sig"))
            if not matches_original(ocr, pdf_path):
                raise ValueError(f"Разбор OCR относится к другой версии PDF документа {entry.id}.")
    return Document(entry=entry, path=pdf_path, ocr=ocr)


def load_library(manifest: Path) -> dict[str, Document]:
    return {entry.id: entry_document(manifest, entry) for entry in read_entries(manifest).values()}


@lru_cache(maxsize=1)
def get_library() -> dict[str, Document]:
    return load_library(library_path())


def include_uploads(documents: dict[str, Document], *, ids=None) -> dict[str, Document]:
    documents = documents.copy()
    for directory in (uploads_path(), scenario_uploads_path()):
        for path in sorted(directory.glob("*.pdf")):
            upload_id, separator, title = path.stem.partition("_")
            if not separator or not title or not path.is_file():
                continue
            document_id = f"upload-{upload_id}"
            if ids is not None and document_id not in ids:
                continue
            entry = LibraryEntry(id=document_id, title=title, pdf=path)
            documents.setdefault(entry.id, Document(entry=entry, path=path, ocr=None))
    return documents


def uploads_path() -> Path:
    return library_path().parent.resolve() / "uploads"


def scenario_uploads_path() -> Path:
    local = library_path().parent.resolve()
    data = ROOT / "data" if local.is_relative_to(ROOT) else local
    return data / "scenario-uploads"


def generated_ocr_path(document_id: str) -> Path:
    return library_path().parent / "ocr" / f"{document_id}.json"


def matches_original(result: DocumentOcr, pdf: Path) -> bool:
    digest = hashlib.sha256()
    with pdf.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return result.sha256 == digest.hexdigest()


@lru_cache(maxsize=1024)
def read_generated_ocr(path: Path, pdf: Path, stamp: tuple[int, ...]) -> Optional[DocumentOcr]:
    try:
        result = DocumentOcr.model_validate_json(path.read_text(encoding="utf-8-sig"))
        return result if matches_original(result, pdf) else None
    except (OSError, ValueError):
        return None


def include_generated_ocr(documents: dict[str, Document]) -> dict[str, Document]:
    for document_id, document in documents.items():
        path = generated_ocr_path(document_id)
        try:
            result_file = path.stat()
            pdf_file = document.path.stat()
        except OSError:
            continue
        stamp = (result_file.st_mtime_ns, result_file.st_size, pdf_file.st_mtime_ns, pdf_file.st_size)
        result = read_generated_ocr(path, document.path, stamp)
        if result is None:
            continue
        if document.ocr is not None:
            pages = {page.number: page for page in result.pages}
            pages.update({page.number: page for page in document.ocr.pages})
            result = document.ocr.model_copy(update={"pages": [pages[number] for number in sorted(pages)]})
        documents[document_id] = replace(document, ocr=result)
    return documents


def read_library() -> dict[str, Document]:
    return include_generated_ocr(include_uploads(get_library()))


def read_selected_library(attached: set[str], selected: set[str]) -> dict[str, Document]:
    manifest = library_path()
    documents = {
        key: entry_document(manifest, entry, with_ocr=key in selected, allow_unavailable=True)
        for key, entry in read_entries(manifest).items() if key in attached and entry.pdf.suffix.lower() == ".pdf"
    }
    documents = include_uploads(documents, ids=attached)
    documents.update(include_generated_ocr({key: doc for key, doc in documents.items() if key in selected}))
    return documents


def library_path() -> Path:
    return Path(os.getenv("KANTKOD_LIBRARY", str(ROOT / "local" / "library.json")))
