import hashlib
import json
import re
from datetime import datetime, timezone
from typing import BinaryIO
from zipfile import ZipFile

from .filing import CaseInventory
from .library import Document


CHUNK_SIZE = 1024 * 1024


class ArchiveSourceChanged(ValueError):
    pass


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
    output: BinaryIO, cases: list[CaseInventory], library: dict[str, Document]
) -> None:
    manifest = {
        "version": 1,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "cases": [],
    }
    inventory_lines = ["Опись электронных дел", ""]
    with ZipFile(output, "w") as archive:
        for case in cases:
            if not case.documents:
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
        archive.writestr("inventory.json", json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")
        archive.writestr("inventory.txt", "\n".join(inventory_lines))
