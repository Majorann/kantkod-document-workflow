import json
from datetime import datetime, timezone
from threading import RLock
from uuid import uuid4

from pydantic import TypeAdapter

from ..core.library import library_path
from ..core.local_io import write_atomic
from .models import SavedScenario, ScenarioDraft

LOCK = RLock()
SCENARIOS = TypeAdapter(list[SavedScenario])
MAX_SAVED = 250


class ScenarioNameConflict(Exception):
    pass


def path():
    return library_path().parent / "scenarios.json"


def list_saved() -> list[SavedScenario]:
    with LOCK:
        try:
            return SCENARIOS.validate_json(path().read_bytes())
        except FileNotFoundError:
            return []


def get_saved(scenario_id: str) -> SavedScenario | None:
    return next((item for item in list_saved() if item.id == scenario_id), None)


def persist(items):
    write_atomic(path(), json.dumps([item.model_dump(mode="json") for item in items], ensure_ascii=False, indent=2))


def save(draft: ScenarioDraft, scenario_id: str | None = None, *, unique_title: bool = False) -> SavedScenario:
    with LOCK:
        items = list_saved()
        current = next((item for item in items if item.id == scenario_id), None)
        if scenario_id is not None and current is None:
            raise KeyError(scenario_id)
        if unique_title and any(item.title.casefold() == draft.title.casefold() for item in items):
            raise ScenarioNameConflict()
        if current is None and len(items) >= MAX_SAVED:
            raise OverflowError()
        now = datetime.now(timezone.utc)
        record = SavedScenario(
            **draft.model_dump(), id=current.id if current else f"custom-{uuid4().hex}",
            created_at=current.created_at if current else now, updated_at=now,
        )
        persist([record if item.id == record.id else item for item in items] if current else [*items, record])
        return record


def delete(scenario_id: str) -> bool:
    with LOCK:
        items = list_saved()
        remaining = [item for item in items if item.id != scenario_id]
        if len(remaining) == len(items):
            return False
        persist(remaining)
        return True
