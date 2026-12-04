import sqlite3
from contextlib import closing, contextmanager
from typing import Iterator, Optional
from uuid import uuid4

from pydantic import BaseModel, Field, TypeAdapter, field_validator

from .document_relationships import normalize_title
from .library import library_path


class RubricTitle(BaseModel):
    title: str = Field(min_length=1, max_length=120)

    @field_validator("title", mode="before")
    @classmethod
    def normalize_title(cls, value: object) -> object:
        return " ".join(value.split()) if isinstance(value, str) else value


class Rubric(RubricTitle):
    id: str = Field(pattern=r"^[a-zA-Z0-9_-]+$")


class RubricGroup(Rubric):
    document_ids: list[str] = Field(default_factory=list)


class RubricAssignment(BaseModel):
    rubric_id: Optional[str]


class DuplicateRubric(ValueError):
    pass


def presets() -> dict[str, Rubric]:
    path = library_path().with_name("rubrics.json")
    if not path.is_file():
        return {}
    items = TypeAdapter(list[Rubric]).validate_json(path.read_text(encoding="utf-8-sig"))
    catalog = {item.id: item for item in items}
    if len(catalog) != len(items) or len({item.title.casefold() for item in items}) != len(items):
        raise ValueError("В заготовках рубрик повторяются ID или названия.")
    return catalog


@contextmanager
def rubric_store() -> Iterator[sqlite3.Connection]:
    path = library_path().with_name("rubrics.sqlite3")
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS rubrics (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                title_key TEXT NOT NULL UNIQUE
            );
            CREATE TABLE IF NOT EXISTS document_rubrics (
                document_id TEXT PRIMARY KEY,
                rubric_id TEXT NOT NULL
            );
        """)
        yield connection


def catalog(connection: sqlite3.Connection) -> dict[str, Rubric]:
    items = presets()
    for rubric_id, title in connection.execute("SELECT id, title FROM rubrics"):
        if rubric_id in items:
            raise ValueError("ID созданной рубрики совпадает с ID заготовки.")
        items[rubric_id] = Rubric(id=rubric_id, title=title)
    return items


def list_groups(document_ids: set[str]) -> list[RubricGroup]:
    with rubric_store() as connection:
        # Read the catalog and its assignments from one snapshot.
        connection.execute("BEGIN")
        groups = {
            item.id: RubricGroup(id=item.id, title=item.title)
            for item in catalog(connection).values()
        }
        for document_id, rubric_id in connection.execute(
            "SELECT document_id, rubric_id FROM document_rubrics ORDER BY document_id"
        ):
            if document_id in document_ids and rubric_id in groups:
                groups[rubric_id].document_ids.append(document_id)
    return sorted(groups.values(), key=lambda item: (item.title.casefold(), item.id))


def create_rubric(title: RubricTitle) -> RubricGroup:
    key = title.title.casefold()
    if any(item.title.casefold() == key for item in presets().values()):
        raise DuplicateRubric

    rubric = RubricGroup(id=uuid4().hex, title=title.title)
    with rubric_store() as connection, connection:
        inserted = connection.execute(
            "INSERT INTO rubrics (id, title, title_key) VALUES (?, ?, ?) "
            "ON CONFLICT(title_key) DO NOTHING",
            (rubric.id, rubric.title, key),
        )
        if not inserted.rowcount:
            raise DuplicateRubric
    return rubric


def set_rubric(document_id: str, rubric_id: Optional[str]) -> None:
    with rubric_store() as connection, connection:
        if rubric_id is None:
            connection.execute("DELETE FROM document_rubrics WHERE document_id = ?", (document_id,))
        else:
            if rubric_id not in catalog(connection):
                raise KeyError(rubric_id)
            connection.execute(
                "INSERT INTO document_rubrics (document_id, rubric_id) VALUES (?, ?) "
                "ON CONFLICT(document_id) DO UPDATE SET rubric_id = excluded.rubric_id",
                (document_id, rubric_id),
            )


def assign_suggested_rubric(document_id: str, target: str | RubricTitle) -> RubricGroup:
    with rubric_store() as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        items = catalog(connection)
        current = connection.execute(
            "SELECT rubric_id FROM document_rubrics WHERE document_id = ?", (document_id,),
        ).fetchone()
        if current and current[0] in items:
            item = items[current[0]]
        elif isinstance(target, str):
            item = items[target]
        else:
            key = normalize_title(target.title)
            matches = [item for item in items.values() if normalize_title(item.title) == key]
            if len(matches) > 1:
                raise DuplicateRubric
            if matches:
                item = matches[0]
            else:
                item = Rubric(id=uuid4().hex, title=target.title)
                connection.execute(
                    "INSERT INTO rubrics (id, title, title_key) VALUES (?, ?, ?)",
                    (item.id, item.title, item.title.casefold()),
                )
        connection.execute(
            "INSERT INTO document_rubrics (document_id, rubric_id) VALUES (?, ?) "
            "ON CONFLICT(document_id) DO UPDATE SET rubric_id = excluded.rubric_id",
            (document_id, item.id),
        )
    return RubricGroup(id=item.id, title=item.title, document_ids=[document_id])
