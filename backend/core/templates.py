import os
import re
from dataclasses import dataclass
from datetime import date as CalendarDate
from io import BytesIO
from pathlib import Path
from typing import Annotated, Any, Literal

from docxtpl import DocxTemplate
from fastapi import APIRouter, Body, Depends, HTTPException, Response
from fastapi.exceptions import RequestValidationError
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, ValidationError


DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
PROJECT_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_ROOT = PROJECT_ROOT / "fixtures" / "templates"
LOCAL_ROOT = PROJECT_ROOT / "data" / "templates"
INVALID_XML = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
router = APIRouter(prefix="/api/v1/templates", tags=["templates"])


def validate_word_text(value: str) -> str:
    if not value.strip():
        raise ValueError("Введите текст.")
    if INVALID_XML.search(value):
        raise ValueError("Удалите недопустимые управляющие символы.")
    return value


WordText = Annotated[str, Field(min_length=1), AfterValidator(validate_word_text)]


class Signer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    position: WordText = Field(title="Должность")
    name: WordText = Field(title="Имя подписанта")


class RegionalAct(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: WordText = Field(title="Заголовок")
    basis: WordText = Field(title="Основание", json_schema_extra={"multiline": True})
    points: list[WordText] = Field(title="Пункты", min_length=1)
    signer: Signer = Field(title="Подписант")
    date: CalendarDate | None = Field(default=None, title="Дата")
    number: WordText | None = Field(default=None, title="Регистрационный номер")


FORM_MODELS: dict[str, type[BaseModel]] = {"regional-act": RegionalAct}


class TemplateSummary(BaseModel):
    id: str = Field(pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
    version: str = Field(pattern=r"^v(?:0|[1-9][0-9]*)$")
    title: WordText
    demo: bool = False


class TemplateMetadata(TemplateSummary):
    filename: Literal["template.docx"]
    model: str = "regional-act"


@dataclass(frozen=True)
class Template:
    metadata: TemplateMetadata
    path: Path
    form: type[BaseModel]

    def render(self, values: BaseModel) -> bytes:
        document = DocxTemplate(self.path)
        document.render(values.model_dump(exclude_none=True), autoescape=True)
        with BytesIO() as output:
            document.save(output)
            return output.getvalue()


def read_catalog(root: Path) -> dict[tuple[str, str], Template]:
    catalog = {}
    root = root.resolve()
    for path in root.glob("*/*/metadata.json"):
        if not path.resolve().is_relative_to(root):
            raise ValueError("Metadata must stay inside the template directory.")
        metadata = TemplateMetadata.model_validate_json(path.read_bytes())
        key = (metadata.id, metadata.version)
        if key != (path.parent.parent.name, path.parent.name):
            raise ValueError("Template metadata does not match its directory.")
        template_path = path.with_name(metadata.filename).resolve()
        if not template_path.is_relative_to(root) or not template_path.is_file():
            raise ValueError("Template must be a file inside the template directory.")
        catalog[key] = Template(metadata, template_path, FORM_MODELS[metadata.model])
    return catalog


def get_catalog() -> dict[tuple[str, str], Template]:
    try:
        configured = os.getenv("KANTKOD_TEMPLATES")
        if configured:
            return read_catalog(Path(configured))
        return read_catalog(LOCAL_ROOT) or read_catalog(DEFAULT_ROOT)
    except (OSError, ValueError, KeyError):
        raise HTTPException(503, "Не удалось загрузить каталог бланков.") from None


Catalog = Annotated[dict[tuple[str, str], Template], Depends(get_catalog)]


def find_template(id: str, version: str, catalog: Catalog) -> Template:
    template = catalog.get((id, version))
    if template is None:
        raise HTTPException(404, "Бланк указанной версии не найден.")
    return template


SelectedTemplate = Annotated[Template, Depends(find_template)]


@router.get("")
def list_templates(catalog: Catalog) -> list[TemplateSummary]:
    latest = {}
    for (template_id, version), template in sorted(
        catalog.items(), key=lambda entry: (entry[0][0], int(entry[0][1][1:])),
    ):
        latest[template_id] = template.metadata
    return list(latest.values())


@router.get("/{id}/versions/{version}", responses={404: {}})
def template_schema(template: SelectedTemplate) -> dict:
    return template.form.model_json_schema()


@router.post(
    "/{id}/versions/{version}/render",
    response_class=Response,
    responses={
        200: {"content": {DOCX_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}}},
        404: {},
    },
)
def render_template(template: SelectedTemplate, payload: Annotated[Any, Body()]) -> Response:
    try:
        values = template.form.model_validate(payload)
    except ValidationError as error:
        issues = error.errors(include_context=False, include_input=False, include_url=False)
        for issue in issues:
            issue["loc"] = ("body", *issue["loc"])
        raise RequestValidationError(issues) from None
    metadata = template.metadata
    return Response(
        template.render(values),
        media_type=DOCX_MEDIA_TYPE,
        headers={"Content-Disposition": f'attachment; filename="{metadata.id}-{metadata.version}.docx"'},
    )
