import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Annotated, Iterator, Optional
from uuid import uuid4

from pydantic import BaseModel, Field, StringConstraints, TypeAdapter

from .document_relationships import normalize_title
from .library import Document, DocumentCard, library_path
from .local_io import write_atomic


class CaseDefinition(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    index: str = Field(min_length=1)
    title: str = Field(min_length=1)
    retention: str = Field(min_length=1)
    keywords: list[str] = Field(default_factory=list, exclude=True)
    section_id: Optional[str] = Field(default=None, exclude=True)


class NomenclatureSection(BaseModel):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")
    index: str = Field(min_length=1)
    title: str = Field(min_length=1)


class CaseAssignment(BaseModel):
    case_id: str


class CaseInventory(CaseDefinition):
    documents: list[DocumentCard] = Field(default_factory=list)


class CaseSuggestion(BaseModel):
    case_id: str
    phrase: str
    page: Optional[int] = None


def suggest_case(document: Document, catalog: dict[str, CaseDefinition]) -> Optional[CaseSuggestion]:
    matches = {}
    title = normalize_title(document.entry.title)
    pages = {
        page.number: normalize_title(" ".join(fragment.text for fragment in page.fragments))
        for page in document.ocr.pages
    } if document.ocr else {}
    for case in catalog.values():
        for phrase in case.keywords:
            normalized = normalize_title(phrase)
            if not normalized:
                continue
            pattern = f" {normalized} "
            page_number = None
            if pattern not in f" {title} ":
                page_number = next((page for page, content in pages.items() if pattern in f" {content} "), None)
                if page_number is None:
                    continue
            matches[case.id] = CaseSuggestion(case_id=case.id, phrase=phrase, page=page_number)
            break
    return next(iter(matches.values())) if len(matches) == 1 else None


class CaseSettings(BaseModel):
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    instructions: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)] = ""


class CaseCreate(CaseSettings):
    index: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
    retention: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)]


class DuplicateCaseIndex(ValueError):
    pass


def nomenclature() -> dict[str, CaseDefinition]:
    path = library_path().with_name("nomenclature.json")
    if not path.is_file():
        return {}
    cases = TypeAdapter(list[CaseDefinition]).validate_json(path.read_text(encoding="utf-8-sig"))
    catalog = {case.id: case for case in cases}
    if len(catalog) != len(cases):
        raise ValueError("В номенклатуре повторяется ID дела.")
    return catalog


def nomenclature_sections() -> list[NomenclatureSection]:
    path = library_path().with_name("nomenclature-sections.json")
    if not path.is_file():
        return []
    sections = TypeAdapter(list[NomenclatureSection]).validate_json(path.read_text(encoding="utf-8-sig"))
    if len({section.id for section in sections}) != len(sections):
        raise ValueError("В номенклатуре повторяется ID раздела.")
    return sections


def case_store_path() -> Path:
    return library_path().with_name("case-projects.sqlite3")


def has_case_table(connection: sqlite3.Connection) -> bool:
    return connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'case_projects'"
    ).fetchone() is not None


@contextmanager
def case_store() -> Iterator[sqlite3.Connection]:
    path = case_store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS case_projects (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                instructions TEXT NOT NULL,
                case_index TEXT,
                retention TEXT
            )
        """)
        yield connection


def case_catalog(connection: sqlite3.Connection | None = None) -> dict[str, CaseDefinition]:
    if connection is None:
        path = case_store_path()
        if not path.is_file():
            return nomenclature()
        with closing(sqlite3.connect(path)) as store:
            return case_catalog(store)
    cases = nomenclature()
    if not has_case_table(connection):
        return cases
    for case_id, title, index, retention in connection.execute(
        "SELECT id, title, case_index, retention FROM case_projects ORDER BY rowid"
    ):
        if case_id in cases:
            cases[case_id] = cases[case_id].model_copy(update={"title": title})
        elif index is not None:
            cases[case_id] = CaseDefinition(id=case_id, title=title, index=index, retention=retention)
    return cases


def create_case(request: CaseCreate) -> CaseInventory:
    case = CaseInventory(id=uuid4().hex, title=request.title, index=request.index, retention=request.retention)
    with case_store() as connection:
        connection.execute("BEGIN IMMEDIATE")
        if any(item.index.casefold() == case.index.casefold() for item in case_catalog(connection).values()):
            raise DuplicateCaseIndex
        connection.execute(
            "INSERT INTO case_projects (id, title, instructions, case_index, retention) VALUES (?, ?, ?, ?, ?)",
            (case.id, case.title, request.instructions, case.index, case.retention),
        )
    return case


def case_settings(case_id: str) -> CaseSettings:
    path = case_store_path()
    if not path.is_file():
        return CaseSettings.model_construct(title=nomenclature()[case_id].title, instructions="")
    with closing(sqlite3.connect(path)) as connection:
        connection.execute("BEGIN")
        case = case_catalog(connection)[case_id]
        row = None
        if has_case_table(connection):
            row = connection.execute("SELECT instructions FROM case_projects WHERE id = ?", (case_id,)).fetchone()
    return CaseSettings.model_construct(title=case.title, instructions=row[0] if row else "")


def update_case(case_id: str, settings: CaseSettings) -> CaseSettings:
    with case_store() as connection:
        connection.execute("BEGIN IMMEDIATE")
        if case_id not in case_catalog(connection):
            raise KeyError(case_id)
        connection.execute(
            "INSERT INTO case_projects (id, title, instructions) VALUES (?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET title = excluded.title, instructions = excluded.instructions",
            (case_id, settings.title, settings.instructions),
        )
    return settings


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
