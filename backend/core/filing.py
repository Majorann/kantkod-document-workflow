from pathlib import Path
from typing import Optional

from pydantic import BaseModel, Field, TypeAdapter

from .library import Document, DocumentCard, library_path
from .local_io import write_atomic


class CaseDefinition(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    index: str = Field(min_length=1)
    title: str = Field(min_length=1)
    retention: str = Field(min_length=1)


class CaseAssignment(BaseModel):
    case_id: str


class CaseInventory(CaseDefinition):
    documents: list[DocumentCard] = Field(default_factory=list)


def case_catalog() -> dict[str, CaseDefinition]:
    path = library_path().with_name("nomenclature.json")
    if not path.is_file():
        return {}
    cases = TypeAdapter(list[CaseDefinition]).validate_json(path.read_text(encoding="utf-8-sig"))
    catalog = {case.id: case for case in cases}
    if len(catalog) != len(cases):
        raise ValueError("В номенклатуре повторяется ID дела.")
    return catalog


def assignment_path(document: Document) -> Path:
    return library_path().with_name("assignments") / f"{document.entry.id}.json"


def assigned_case(document: Document) -> Optional[str]:
    path = assignment_path(document)
    if not path.is_file():
        return None
    return CaseAssignment.model_validate_json(path.read_text(encoding="utf-8")).case_id


def assign(document: Document, case: CaseDefinition) -> None:
    confirmation = CaseAssignment(case_id=case.id)
    write_atomic(assignment_path(document), confirmation.model_dump_json() + "\n")


def inventory(library: dict[str, Document]) -> list[CaseInventory]:
    cases = {
        case.id: CaseInventory(**case.model_dump()) for case in case_catalog().values()
    }
    for document in library.values():
        case = cases.get(assigned_case(document))
        if case is not None:
            case.documents.append(document.card())
    return list(cases.values())
