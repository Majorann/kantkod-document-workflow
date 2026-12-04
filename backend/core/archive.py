import hashlib
import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import BinaryIO, Collection
from zipfile import ZipFile, ZipInfo

from pydantic import AwareDatetime, BaseModel, Field

from ..schemas import AnalysisResult
from .document_relationships import Relationship, find_relationships
from .filing import CaseInventory
from .library import Document


CHUNK_SIZE = 1024 * 1024


class ArchiveSourceChanged(ValueError):
    pass


class ChatTranscript(BaseModel):
    title: str = Field(min_length=1)
    created_at: AwareDatetime | None = None
    text: str = Field(min_length=1)


class CaseArchiveRequest(BaseModel):
    ocr: bool = False
    relationships: bool = False
    checks: bool = False
    chats: list[ChatTranscript] = Field(default_factory=list)


class CaseArchiveOptions(BaseModel):
    ocr: bool
    relationships: bool
    checks: bool


CaseChecks = dict[str, list[tuple[str | None, AnalysisResult]]]


@dataclass(frozen=True)
class CaseCopy:
    options: CaseArchiveRequest
    checks: CaseChecks


def write_pdf(archive: ZipFile, document: Document, archive_path: str) -> str:
    digest = hashlib.sha256()
    with document.path.open("rb") as source, archive.open(archive_path, "w", force_zip64=True) as entry:
        for chunk in iter(lambda: source.read(CHUNK_SIZE), b""):
            digest.update(chunk)
            entry.write(chunk)
    checksum = digest.hexdigest()
    if document.ocr and document.ocr.sha256 != checksum:
        raise ArchiveSourceChanged(f"PDF изменился после распознавания: {document.entry.id}.")
    return checksum


def build_archive(
    output: BinaryIO, cases: list[CaseInventory], library: dict[str, Document], *, case_copy: CaseCopy | None = None,
) -> None:
    created_at = datetime.now(timezone.utc)
    manifest = {
        "version": 1,
        "created_at": created_at.isoformat(),
        "cases": [],
    }
    inventory_lines = ["Опись электронных дел", ""]
    with ZipFile(output, "w") as archive:
        for case in cases:
            if not case.documents and case_copy is None:
                continue
            safe_index = re.sub(r"[^\w-]+", "_", case.index).strip("_")[:48]
            folder = f"cases/{safe_index or 'case'}--{case.id}"
            record = case.model_dump(exclude={"documents"})
            record["documents"] = []
            inventory_lines.extend([f"{case.index} · {case.title}", f"Срок хранения: {case.retention}"])
            for card in case.documents:
                document = library[card.id]
                archive_path = f"{folder}/document-{card.id}.pdf"
                checksum = write_pdf(archive, document, archive_path)
                record["documents"].append({
                    "id": card.id,
                    "title": card.title,
                    "number": card.number,
                    "date": card.date.isoformat() if card.date else None,
                    "path": archive_path,
                    "source_name": document.path.name,
                    "sha256": checksum,
                })
                details = [card.title]
                if card.number:
                    details.append(f"№ {card.number}")
                if card.date:
                    details.append(card.date.isoformat())
                inventory_lines.append(f"- {' · '.join(details)}")
                inventory_lines.append(f"  {archive_path}")
            manifest["cases"].append(record)
            inventory_lines.append("")
            if case_copy is not None:
                write_case_details(archive, folder, record["documents"], library, case_copy)
        archive.writestr("inventory.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        archive.writestr("inventory.txt", "\n".join(inventory_lines))
        if case_copy is not None:
            for index, chat in enumerate(case_copy.options.chats, start=1):
                entry = ZipInfo(f"chats/chat-{index}.txt", created_at.timetuple()[:6])
                entry.create_system = 3  # Store Unix read-only mode together with the DOS read-only flag.
                entry.external_attr = (0o100444 << 16) | 0x01
                date = chat.created_at.isoformat() if chat.created_at else "Дата не сохранена"
                archive.writestr(entry, f"{chat.title}\n{date}\n\nСведения о документах сверяйте по оригиналам PDF.\n\n{chat.text}\n")


def archived_pdf_url(url: str, paths: dict[str, str]) -> str | None:
    base, separator, fragment = url.partition("#")
    path = paths.get(base)
    return f"{path}{separator}{fragment}" if path is not None else None


def case_relationships(
    library: dict[str, Document], document: Document, case_ids: Collection[str],
) -> list[Relationship]:
    # Resolve against the library so excluding other cases cannot turn an ambiguous match into a unique one.
    return [relation for relation in find_relationships(library, document)
            if relation.document is None or relation.document.id in case_ids]


def checks_for_version(
    saved: list[tuple[str | None, AnalysisResult]], checksum: str | None,
) -> list[tuple[str | None, AnalysisResult]]:
    return [(sha256, result) for sha256, result in saved if sha256 is None or sha256 == checksum]


def case_archive_options(case: CaseInventory, library: dict[str, Document], checks: CaseChecks) -> CaseArchiveOptions:
    case_ids = {card.id for card in case.documents}
    return CaseArchiveOptions(
        ocr=any(card.indexed_pages for card in case.documents),
        relationships=any(
            library[doc_id].entry.attachment_of in case_ids or case_relationships(library, library[doc_id], case_ids)
            for doc_id in case_ids
        ),
        checks=any(checks_for_version(checks[doc_id], library[doc_id].ocr.sha256 if library[doc_id].ocr else None)
                   for doc_id in case_ids),
    )


def write_case_details(
    archive: ZipFile, folder: str, records: list[dict], library: dict[str, Document], case_copy: CaseCopy,
) -> None:
    options = case_copy.options
    if not (options.ocr or options.relationships or options.checks):
        return
    by_id = {record["id"]: record for record in records}
    paths = {f"/api/v1/library/{record['id']}/pdf": record["path"] for record in records}
    details = []
    for record in records:
        doc_id = record["id"]
        document = library[doc_id]
        detail = {"document": record}
        if options.ocr:
            detail["ocr"] = write_case_ocr(archive, folder, document, record["source_name"])
        if options.relationships:
            relationships = []
            if document.entry.attachment_of in by_id:
                relationships.append({"kind": "attachment_of", "document": by_id[document.entry.attachment_of]})
            for relation in case_relationships(library, document, by_id.keys()):
                serialized = relation.model_dump(exclude={"document"})
                serialized["document"] = by_id[relation.document.id] if relation.document else None
                serialized["evidence"]["pdf_url"] = archived_pdf_url(relation.evidence.pdf_url, paths)
                relationships.append(serialized)
            detail["relationships"] = relationships
        if options.checks:
            detail["completeness"] = archived_checks(case_copy.checks[doc_id], record["sha256"], paths)
        details.append(detail)

    archive.writestr("case-details.json", json.dumps({"documents": details}, ensure_ascii=False, indent=2) + "\n")


def write_case_ocr(archive: ZipFile, folder: str, document: Document, source_name: str) -> dict:
    card = document.card()
    ocr = {"status": card.ocr_status, "indexed_pages": card.indexed_pages, "processed_pages": card.ocr_processed_pages}
    if document.ocr is not None:
        ocr["path"] = f"{folder}/ocr-{card.id}.json"
        # Use the original filename, without any workstation path stored by OCR.
        payload = document.ocr.model_copy(update={"source": source_name})
        archive.writestr(ocr["path"], payload.model_dump_json(indent=2) + "\n")
    else:
        ocr["message"] = "OCR не проводился или результат не сохранён."
    return ocr


def archived_checks(saved: list[tuple[str | None, AnalysisResult]], checksum: str, paths: dict[str, str]) -> dict:
    runs = []
    for sha256, result in checks_for_version(saved, checksum):
        data = result.model_dump()
        for check in data["checks"]:
            for evidence in check["evidence"]:
                if evidence["pdf_url"]:
                    evidence["pdf_url"] = archived_pdf_url(evidence["pdf_url"], paths)
        runs.append({"state": "completed", "sha256": sha256, "result": data})
    if runs:
        return {"state": "completed", "runs": runs}
    return {
        "state": "not_checked",
        "message": "Нет завершённой проверки для этой версии PDF." if saved else "Нет сохранённой завершённой проверки.",
    }
