import json
import re
from datetime import date
from hashlib import sha256
from itertools import zip_longest
from threading import Event, Lock
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import Field, StrictBool, TypeAdapter, ValidationError

from .. import deepseek
from ..core.library import library_path
from ..core.local_io import write_atomic
from ..core.templates import Catalog, find_template, validate_word_text
from .documents import extract
from .handlers import MODEL_ERRORS
from .models import DocumentId, StrictModel, Version


class FileRef(StrictModel):
    id: DocumentId
    version: Version


class DraftInput(FileRef):
    source_id: Version | None = None
    page: int | None = Field(default=None, ge=1)
    quote: str | None = Field(default=None, max_length=500)


class DraftSettings(StrictModel):
    template_id: DocumentId
    template_version: str = Field(pattern=r"^v(?:0|[1-9][0-9]*)$", max_length=12)
    instruction: str = Field(default="", max_length=1800)
    references: list[FileRef] = Field(default_factory=list, max_length=4)


class Profile(DraftSettings):
    title: str = Field(min_length=1, max_length=100)


class SavedProfile(Profile):
    id: DocumentId


class DraftRequest(DraftSettings):
    brief: str = Field(default="", max_length=1000)
    inputs: list[DraftInput] = Field(default_factory=list, max_length=4)


class ApprovedDraft(DraftRequest):
    fingerprint: Version
    approved: StrictBool


class Passage(StrictModel):
    id: str
    text: str
    role: Literal["reference", "input", "brief"]
    title: str
    url: str | None = None


class DraftPreview(StrictModel):
    fingerprint: Version
    instruction: str
    passages: list[Passage]
    limits: list[str]


class ProposedField(StrictModel):
    field: Literal["title", "basis", "points", "signer.position", "signer.name", "date", "number"]
    value: str = Field(min_length=1, max_length=4000)
    fragment_id: str
    quote: str = Field(min_length=1, max_length=500)


class ModelDraft(StrictModel):
    fields: list[ProposedField] = Field(max_length=28)


PROFILES = TypeAdapter(list[SavedProfile])
LOCK = Lock()


def profiles_path():
    return library_path().parent / "document-draft-profiles.json"


def read_profiles() -> list[SavedProfile]:
    try:
        return PROFILES.validate_json(profiles_path().read_bytes())
    except FileNotFoundError:
        return []
    except (OSError, ValueError):
        raise HTTPException(503, "Не удалось прочитать сохранённые сценарии создания.") from None


def resolve_files(resolve, refs):
    versions = {ref.id: ref.version for ref in refs}
    if len(versions) != len(refs):
        raise HTTPException(422, "Один файл можно приложить только один раз.")
    ids = list(versions)
    documents = resolve(ids, ids)
    for document in documents:
        card = document.card
        if card.version != versions[card.id] or not document.unchanged():
            raise HTTPException(409, f"Файл «{card.title}» изменился. Прикрепите его заново.")
    return documents


def prioritize_search_source(sources, item: DraftInput):
    if not (item.source_id or item.quote or item.page):
        return sources, False
    quote = " ".join((item.quote or "").split())
    matched, page_sources, other = [], [], []
    for source in sources:
        page = getattr(source.location, "page", None)
        if source.id == item.source_id or (quote and (item.page is None or item.page == page)
                                           and quote in " ".join(source.quote.split())):
            matched.append(source)
        elif item.page and page == item.page:
            page_sources.append(source)
        else:
            other.append(source)
    return [*matched, *page_sources, *other], bool(item.source_id or quote) and not matched


def make_preview(request: DraftRequest, catalog, resolve) -> DraftPreview:
    template = find_template(request.template_id, request.template_version, catalog)
    try:
        template_digest = sha256(template.path.read_bytes()).hexdigest()
    except OSError:
        raise HTTPException(503, "Не удалось прочитать выбранный бланк.") from None
    documents = resolve_files(resolve, [*request.inputs, *request.references])
    groups = []
    limits = []
    for index, document in enumerate(documents):
        reading = extract(document, Event())
        title = document.card.title
        if not reading.sources:
            raise HTTPException(422, f"«{title}». {reading.coverage().reason} Прикрепите читаемую версию.")
        if reading.reason or reading.skipped_pages:
            limits.append(f"«{title}» прочитан частично. {reading.reason}".strip())
        role = "input" if index < len(request.inputs) else "reference"
        sources = reading.sources
        if role == "input":
            sources, missing_quote = prioritize_search_source(sources, request.inputs[index])
            if missing_quote:
                limits.append(f"«{title}». Не удалось восстановить точную цитату из поиска. Проверьте показанные выдержки.")
        groups.append([
            Passage(id=source.id, text=source.quote[:500], role=role, title=title, url=source.original_url)
            for source in sources[:24]
        ])
    passages = [Passage(id="brief", text=request.brief.strip(), role="brief", title="Задание")] if request.brief.strip() else []
    passages.extend(
        passage for row in zip_longest(*groups) for passage in row if passage is not None
    )
    passages = passages[:24]
    if not passages:
        raise HTTPException(422, "Введите задание или прикрепите материалы для черновика.")
    if documents:
        limits.append("Для черновика используются только показанные выдержки. Проверьте, достаточно ли их для заполнения бланка.")
    snapshot = [template_digest, request.model_dump(include=set(DraftRequest.model_fields)),
                [item.model_dump() for item in passages], limits]
    fingerprint = sha256(json.dumps(snapshot, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    return DraftPreview(fingerprint=fingerprint, instruction=request.instruction, passages=passages, limits=limits)


def checked_fields(response, preview):
    model = ModelDraft.model_validate(response.data)
    sources = {item.id: item for item in preview.passages}
    fields = []
    seen = set()
    for item in model.fields:
        source = sources.get(item.fragment_id)
        if not source or not item.quote.strip() or item.quote not in source.text:
            continue
        if item.field in {"signer.position", "signer.name", "date", "number"}:
            value = " ".join(item.value.split())
            quote = " ".join(item.quote.split())
            variants = [value]
            if item.field == "date":
                try:
                    parsed_date = date.fromisoformat(value)
                except ValueError:
                    continue
                if parsed_date.isoformat() != value:
                    continue
                variants.append(parsed_date.strftime("%d.%m.%Y"))
            if source.role == "reference" or not any(
                re.search(r"(?<!\w)" + re.escape(variant) + r"(?!\w)", quote) for variant in variants
            ):
                continue
        try:
            validate_word_text(item.value)
        except ValueError:
            continue
        if (item.field != "points" and item.field in seen) or item in fields:
            continue
        seen.add(item.field)
        fields.append(item)
    return fields


def draft_router(resolve):
    api = APIRouter(prefix="/document-drafts")

    @api.get("/profiles")
    def list_profiles() -> list[SavedProfile]:
        with LOCK:
            return read_profiles()

    @api.put("/profiles/{profile_id}")
    def save_profile(profile_id: DocumentId, profile: Profile, catalog: Catalog) -> SavedProfile:
        find_template(profile.template_id, profile.template_version, catalog)
        resolve_files(resolve, profile.references)
        title = profile.title.strip()
        if not title:
            raise HTTPException(422, "Введите название сценария.")
        with LOCK:
            current = read_profiles()
            remaining = [item for item in current if item.id != profile_id]
            if len(remaining) >= 100:
                raise HTTPException(409, "Достигнут лимит сохранённых сценариев создания.")
            if any(item.title.casefold() == title.casefold() for item in remaining):
                raise HTTPException(409, "Сценарий с таким названием уже есть.")
            record = SavedProfile(**profile.model_dump(exclude={"title"}), id=profile_id, title=title)
            try:
                write_atomic(profiles_path(), json.dumps(
                    [item.model_dump() for item in [*remaining, record]], ensure_ascii=False, indent=2,
                ))
            except OSError:
                raise HTTPException(503, "Не удалось сохранить сценарий создания.") from None
            return record

    @api.post("/preview")
    def preview(request: DraftRequest, catalog: Catalog) -> DraftPreview:
        return make_preview(request, catalog, resolve)

    @api.post("/generate")
    def generate(request: ApprovedDraft, catalog: Catalog) -> ModelDraft:
        if not request.approved:
            raise HTTPException(403, "Подтвердите отправку показанных данных в DeepSeek.")
        if not deepseek.live_available():
            raise HTTPException(503, "DeepSeek недоступен. Поля бланка можно заполнить вручную.")
        preview = make_preview(request, catalog, resolve)
        if preview.fingerprint != request.fingerprint:
            raise HTTPException(409, "Материалы изменились. Откройте предпросмотр заново.")
        fragments = [deepseek.Fragment(fragment_id=item.id, text=item.text) for item in preview.passages]
        context = json.dumps({
            "user_instruction": preview.instruction,
            "template_type": find_template(request.template_id, request.template_version, catalog).metadata.model,
            "source_roles": {item.id: item.role for item in preview.passages},
        }, ensure_ascii=False)
        try:
            response = deepseek.request_full_json(
                fragments, full_text_approved=True, instruction=context,
                instructions=(
                    'Prepare a Russian draft containing only {"fields":[{"field":"...",'
                    '"value":"...","fragment_id":"...","quote":"exact verbatim substring"}]}. '
                    'Allowed fields: title, basis, points (one item per point, in order), signer.position, '
                    'signer.name, date (ISO YYYY-MM-DD), number. Follow user_instruction for drafting. '
                    'Use reference fragments for background and established rules. Use input and brief '
                    'for facts of this draft. Never copy old signers, dates or registration numbers from references. '
                    'For each field cite a fragment and verbatim quote that supports it. '
                    'Leave unknown or conflicting fields out. Never invent facts or write placeholders.'
                ),
            )
            fields = [] if response.mock else checked_fields(response, preview)
        except (ValidationError, *MODEL_ERRORS):
            fields = []
        if not fields:
            raise HTTPException(502, "DeepSeek не вернул полей с проверяемыми выдержками. Заполните бланк вручную.")
        return ModelDraft(fields=fields)

    return api
