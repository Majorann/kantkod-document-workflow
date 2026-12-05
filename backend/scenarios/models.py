from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictBool, field_validator, model_validator


class StrictModel(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


DocumentId = Annotated[str, Field(pattern=r"^[a-zA-Z0-9_-]+$", max_length=128)]
Version = Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
Format = Literal["pdf", "docx", "xlsx", "txt", "md", "png", "jpg", "jpeg"]
CHANGE_IMPACT_FORMATS: tuple[Format, ...] = ("pdf", "docx")
OperationId = Literal["search", "summary", "package", "change_impact", "spelling", "full_ai", "consultation"]
Color = Literal["blue", "teal", "green", "amber", "violet", "slate", "red", "orange", "pink", "indigo", "lime", "cyan"]
Icon = Literal[
    "search", "summary", "package", "spellcheck", "scan", "settings", "wand",
    "folder", "archive", "clipboard", "checklist", "pen", "book", "bookmark",
    "calendar", "clock", "mail", "people", "building", "scales", "link", "lock",
    "chart", "table", "globe", "flag", "star", "bulb", "code", "briefcase", "tag",
]
FullCategory = Literal[
    "contradictions", "dates_deadlines", "object_names", "terminology", "references",
    "ambiguity", "obligations", "language",
]
SummaryTopic = Literal["purpose", "provisions", "obligations", "deadlines", "responsible", "decisions"]
FindingStatus = Literal["confirmed", "potential", "not_found", "needs_review", "not_checked", "unavailable"]


class Operation(StrictModel):
    id: OperationId
    categories: list[FullCategory] | None = Field(default=None, min_length=1, max_length=8)
    topics: list[SummaryTopic] | None = Field(default=None, min_length=1, max_length=6)

    @model_validator(mode="after")
    def check_options(self):
        for value, operation in ((self.categories, "full_ai"), (self.topics, "summary")):
            if value is not None and (self.id != operation or len(set(value)) != len(value)):
                raise ValueError(f"Недопустимые или повторяющиеся параметры операции {self.id}.")
        return self


class ScenarioDraft(StrictModel):
    title: str = Field(min_length=1, max_length=100)
    description: str = Field(default="", max_length=500)
    instruction: str = Field(default="", max_length=1800)
    operations: list[Operation] = Field(min_length=1, max_length=5)
    formats: list[Format] = Field(min_length=1, max_length=8)
    icon: Icon = "settings"
    color: Color = "slate"

    @model_validator(mode="after")
    def check_combination(self):
        ids = [operation.id for operation in self.operations]
        if len(set(ids)) != len(ids) or len(set(self.formats)) != len(self.formats):
            raise ValueError("Операции и форматы должны быть уникальными.")
        if ids == ["change_impact"] and set(self.formats).issubset(CHANGE_IMPACT_FORMATS):
            return self
        broad = any(key in ("search", "summary", "consultation") for key in ids)
        if (not broad and set(self.formats) != {"pdf"}) or ("pdf" not in self.formats and
                any(key not in ("search", "summary", "consultation") for key in ids)):
            raise ValueError("Каждая операция и каждый формат должны применяться хотя бы к части комплекта.")
        return self


class CustomScenarioDraft(ScenarioDraft):
    @field_validator("operations")
    @classmethod
    def builtin_only(cls, operations: list[Operation]) -> list[Operation]:
        if any(operation.id == "change_impact" for operation in operations):
            raise ValueError("«Что затронуло изменение?» доступен как отдельный встроенный сценарий.")
        return operations


class SavedScenario(CustomScenarioDraft):
    id: str
    created_at: datetime
    updated_at: datetime


class ScenarioTransfer(StrictModel):
    version: Literal[1]
    type: Literal["custom"]
    scenario: ScenarioDraft

    @field_validator("version", mode="before")
    @classmethod
    def integer_version(cls, value):
        if type(value) is not int:
            raise ValueError("Версия должна быть целым числом.")
        return value


class ScenarioImportPreview(BaseModel):
    transfer: ScenarioTransfer
    name_conflict: bool


class OperationInfo(BaseModel):
    id: OperationId
    title: str
    formats: list[Format]
    min_documents: int = 1
    max_documents: int
    ai: Literal["none", "optional", "required"]
    permissions: list[str]
    available: bool
    unavailable_reason: str | None = None


class CatalogScenario(BaseModel):
    id: str
    draft: ScenarioDraft
    operations: list[OperationInfo]
    min_documents: int = 1
    max_documents: int
    ai: Literal["none", "optional", "required"]
    permissions: list[str]
    available: bool
    unavailable_reasons: list[str]


class Catalog(BaseModel):
    builtins: list[CatalogScenario]
    operations: list[OperationInfo]
    icons: list[Icon]
    colors: list[Color]
    categories: dict[FullCategory, str]
    topics: dict[SummaryTopic, str]
    wizard: Literal["available", "unavailable"]
    wizard_unavailable_reason: str | None = None


class FullConsent(StrictModel):
    document_id: DocumentId
    version: Version
    approved: StrictBool

    @field_validator("approved")
    @classmethod
    def must_be_approved(cls, value: bool) -> bool:
        if not value:
            raise ValueError("Для передачи полного текста требуется явное согласие.")
        return value


class Permissions(StrictModel):
    allow_model: StrictBool = False
    allow_web: StrictBool = False
    full_text: FullConsent | None = None
    excerpt_ids: list[Version] = Field(default_factory=list, max_length=8)


class ChangeImpactRoles(StrictModel):
    old_revision_id: DocumentId
    new_revision_id: DocumentId
    instruction_id: DocumentId

    def ordered_ids(self) -> tuple[str, str, str]:
        return self.old_revision_id, self.new_revision_id, self.instruction_id


class RunRequest(StrictModel):
    document_ids: list[DocumentId] = Field(default_factory=list, max_length=20)
    mention_ids: list[DocumentId] = Field(default_factory=list, max_length=20)
    versions: dict[DocumentId, Version] = Field(default_factory=dict, max_length=20)
    query: str = Field(default="", max_length=4000)
    public_query: str = Field(default="", max_length=1000)
    scenario_id: DocumentId | None = None
    parameters: list[Operation] = Field(default_factory=list, max_length=5)
    permissions: Permissions = Field(default_factory=Permissions)
    change_impact: ChangeImpactRoles | None = None


class ImageRecognition(StrictModel):
    engine: Literal["windows", "deepseek"]
    state: Literal["ready", "partial", "empty", "failed"]
    reason: str = ""


class Attachment(StrictModel):
    id: DocumentId
    title: str
    format: Format
    version: Version | None
    original_url: str
    mention: str
    reason: str | None = None
    image_ocr: ImageRecognition | None = None


@dataclass(frozen=True)
class ExecutionContext:
    attached_ids: tuple[str, ...]
    mentioned_ids: tuple[str, ...]
    versions: dict[str, str | None]
    query: str
    scenario_id: str | None
    scenario: ScenarioDraft
    operations: tuple[Operation, ...]
    permissions: Permissions
    public_query: str = ""


class PdfLocation(BaseModel):
    kind: Literal["pdf"] = "pdf"
    page: int
    fragment_ids: list[str]
    start: int | None = None
    end: int | None = None


class DocxLocation(BaseModel):
    kind: Literal["docx"] = "docx"
    section: int
    block_path: list[int]
    element: Literal["heading", "paragraph", "table_cell"]
    row: int | None = None
    column: int | None = None


class XlsxLocation(BaseModel):
    kind: Literal["xlsx"] = "xlsx"
    sheet: str
    cell: str
    table: str | None = None


class TextLocation(BaseModel):
    kind: Literal["text"] = "text"
    line: int = Field(ge=1)
    column: int = Field(ge=1)


class ImageLocation(BaseModel):
    kind: Literal["image"] = "image"
    line: int = Field(ge=1)
    column: int = Field(ge=1)
    engine: Literal["windows", "deepseek"]


Location = Annotated[PdfLocation | DocxLocation | XlsxLocation | TextLocation | ImageLocation, Field(discriminator="kind")]


class CellValue(BaseModel):
    formula: str | None = None
    cached_value: str | None = None
    value_type: str
    value: str | None = None


class Source(BaseModel):
    id: str
    document_id: DocumentId
    version: Version
    title: str
    format: Format
    quote: str
    location: Location
    original_url: str
    origin: Literal["native_text", "ocr", "structured"]
    pdf_url: str | None = None
    cell_value: CellValue | None = None


WebStatus = Literal["off", "not_used", "unavailable", "no_sources", "cited"]


class WebSource(BaseModel):
    id: str
    title: str
    url: str


class Finding(BaseModel):
    operation: OperationId
    status: FindingStatus
    title: str
    detail: str = ""
    source_ids: list[str] = Field(default_factory=list)
    category: FullCategory | None = None
    topic: SummaryTopic | None = None
    original_word: str | None = None
    suggestion: str | None = None
    code: str | None = None


class OpenOriginal(BaseModel):
    type: Literal["open_original"] = "open_original"
    document_id: DocumentId
    version: Version


class GoToSource(BaseModel):
    type: Literal["go_to_source"] = "go_to_source"
    source_id: str


class AttachMissing(BaseModel):
    type: Literal["attach_missing"] = "attach_missing"
    label: str
    source_ids: list[str]


class Rerun(BaseModel):
    type: Literal["rerun"] = "rerun"
    scenario_id: str | None


class FollowUp(BaseModel):
    type: Literal["follow_up"] = "follow_up"


Action = Annotated[OpenOriginal | GoToSource | AttachMissing | Rerun | FollowUp, Field(discriminator="type")]


class SkippedPage(BaseModel):
    page: int
    reason: str


class DocumentCoverage(BaseModel):
    document_id: DocumentId
    format: Format
    state: Literal["processed", "partial", "skipped"]
    reason: str = ""
    total_pages: int | None = None
    text_pages: int | None = None
    fully_processed_pages: int | None = None
    partially_processed_pages: int | None = None
    elements_seen: int | None = None
    elements_selected: int | None = None
    skipped_pages: list[SkippedPage] = Field(default_factory=list)


class SkippedBlock(BaseModel):
    phase: Literal["document", "cross_check"]
    index: int
    pages: list[int] = Field(default_factory=list)
    reason: str


class Coverage(BaseModel):
    operation: OperationId
    documents: list[DocumentCoverage] = Field(default_factory=list)
    blocks_total: int | None = None
    blocks_processed: int | None = None
    skipped_blocks: list[SkippedBlock] = Field(default_factory=list)
    cross_check: Literal["not_needed", "pending", "completed", "partial", "failed", "cancelled"] | None = None
    cross_groups_total: int | None = None
    cross_groups_processed: int | None = None
    deadline_comparisons: int | None = None


class AIUse(BaseModel):
    operation: OperationId
    state: Literal["not_requested", "unavailable", "running", "completed", "partial", "failed", "declined", "cancelled"]
    reason: str = ""
    requests_attempted: int = 0
    requests_succeeded: int = 0


class Issue(BaseModel):
    operation: OperationId | None = None
    code: str
    message: str


class OperationResult(BaseModel):
    operation: OperationId
    state: Literal["running", "completed", "partial", "unavailable", "cancelled"]
    summary: str


class Result(BaseModel):
    scenario_id: str | None
    document_ids: list[DocumentId]
    summary: str
    markdown: str = ""
    operations: list[OperationResult] = Field(default_factory=list)
    findings: list[Finding] = Field(default_factory=list)
    sources: list[Source] = Field(default_factory=list)
    web_sources: list[WebSource] = Field(default_factory=list)
    web_status: WebStatus = "off"
    coverage: list[Coverage] = Field(default_factory=list)
    actions: list[Action] = Field(default_factory=list)
    ai: list[AIUse] = Field(default_factory=list)
    limitations: list[Issue] = Field(default_factory=list)
    errors: list[Issue] = Field(default_factory=list)


class Progress(BaseModel):
    phase: Literal["queued", "local", "extracting", "blocks", "cross_check", "done"] = "queued"
    completed: int = 0
    total: int | None = None


class Run(BaseModel):
    id: str
    state: Literal["queued", "running", "cancelling", "completed", "cancelled", "failed"]
    progress: Progress
    result: Result | None = None


class WizardRequest(StrictModel):
    description: str = Field(min_length=1, max_length=2000)
    allow_model: StrictBool = False


class WizardResult(BaseModel):
    state: Literal["draft", "unavailable", "invalid_response"]
    draft: ScenarioDraft | None = None
    reason: str = ""
