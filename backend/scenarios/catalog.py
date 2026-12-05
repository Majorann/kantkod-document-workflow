from typing import get_args

from .. import deepseek
from .models import CHANGE_IMPACT_FORMATS, Catalog, CatalogScenario, Color, Format, Icon, Operation, OperationInfo, ScenarioDraft

MAX_DOCUMENTS = 20
FORMATS: list[Format] = ["pdf", "docx", "xlsx", "txt", "md", "png", "jpg", "jpeg"]
MODEL_REASON = "Нужны живой DeepSeek, ключ и глобальное разрешение передачи данных."
CATEGORIES = {
    "contradictions": "Внутренние смысловые противоречия",
    "dates_deadlines": "Несогласованные сроки и даты",
    "object_names": "Различающиеся наименования одного объекта",
    "terminology": "Непоследовательное употребление терминов",
    "references": "Некорректные внутренние отсылки",
    "ambiguity": "Неоднозначные формулировки",
    "obligations": "Недостаточно определённые обязанности",
    "language": "Грамматика и стиль",
}
TOPICS = {
    "purpose": "Назначение", "provisions": "Ключевые положения", "obligations": "Обязательства",
    "deadlines": "Сроки", "responsible": "Ответственные", "decisions": "Решения",
}
SPECS = {
    "consultation": ("Консультация", "Ответ по документам или публичным интернет-источникам.", "search", "blue"),
    "search": ("Найти ответ с источниками", "Поиск по тексту прикреплённых документов.", "search", "blue"),
    "summary": ("Краткая сводка", "Извлечение положений, сроков, обязательств и решений.", "summary", "teal"),
    "package": ("Проверка комплекта", "Связи, реквизиты, приложения и расхождения сроков.", "package", "green"),
    "change_impact": ("Что затронуло изменение?", "Проверьте, остался ли прежний срок в связанной инструкции.", "summary", "teal"),
    "spelling": ("Орфография", "Локальная словарная проверка текста PDF и сохранённого OCR.", "spellcheck", "amber"),
    "full_ai": ("Полная ИИ-проверка", "Последовательная и межблочная проверка доступного текста одного PDF.", "scan", "violet"),
}

BUILTINS = {
    key: ScenarioDraft(
        title=title, description=description, operations=[Operation(id=key)],
        formats=(FORMATS if key in ("search", "summary", "consultation")
                 else list(CHANGE_IMPACT_FORMATS) if key == "change_impact" else ["pdf"]), icon=icon, color=color,
    )
    for key, (title, description, icon, color) in SPECS.items()
}


def operation_catalog() -> dict[str, OperationInfo]:
    rows = {}
    for key, draft in BUILTINS.items():
        full = key == "full_ai"
        optional = key in ("search", "summary", "consultation", "package")
        available = not full or deepseek.live_available()
        rows[key] = OperationInfo(
            id=key, title=draft.title, formats=draft.formats,
            min_documents=3 if key == "change_impact" else 0 if key == "consultation" else 1,
            max_documents=3 if key == "change_impact" else 1 if full else MAX_DOCUMENTS,
            ai="required" if full else "optional" if optional else "none",
            permissions=(["allow_model", "version_specific_full_text"] if full else
                         ["allow_model", "approved_excerpts", "allow_web"] if key == "consultation" else
                         ["allow_model", "approved_excerpts"] if optional else []),
            available=available, unavailable_reason=None if available else MODEL_REASON,
        )
    return rows


def catalog() -> Catalog:
    rows = operation_catalog()
    return Catalog(
        builtins=[CatalogScenario(
            id=key, draft=draft, operations=[rows[key]],
            min_documents=rows[key].min_documents, max_documents=rows[key].max_documents,
            ai=rows[key].ai, permissions=rows[key].permissions, available=rows[key].available,
            unavailable_reasons=[rows[key].unavailable_reason] if rows[key].unavailable_reason else [],
        ) for key, draft in BUILTINS.items()],
        operations=[item for key, item in rows.items() if key != "change_impact"],
        icons=list(get_args(Icon)), colors=list(get_args(Color)),
        categories=CATEGORIES, topics=TOPICS, wizard="available" if deepseek.live_available() else "unavailable",
        wizard_unavailable_reason=None if deepseek.live_available() else MODEL_REASON,
    )
