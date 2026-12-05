import re
from dataclasses import dataclass
from typing import Literal

from pydantic import BaseModel, Field

from ..core.analysis_history import review_version
from ..core.library import Document
from ..core.ocr import pdf_page_count


Role = Literal["draft", "instruction"]
FILE_LABELS = {"draft": "Проект", "instruction": "Инструкция"}

ACTOR = (
    r"(?:ответственный\s+)?"
    r"(?:исполнитель|сотрудник|специалист|работник|секретарь|руководитель|отдел|управление|департамент|служба)"
    r"(?:\s+(?!(?:не|если|при|после|кроме|до|в случае)\b)[а-яё][а-яё-]*){0,8}"
)
PREPARES = r"(?:(?:готовит|подготавливает|(?:обязан|должен)\s+подготовить)\s+ответ|осуществляет\s+подготовку\s+ответа)"
REGISTRATION = (
    r"(?:со\s+дня|с\s+даты)\s+регистрации"
    r"(?:\s+(?:(?:первичного|такого)\s+)?обращения)?"
)
NUMBERING = r"(?:(?P<point>\d+(?:\.\d+)*)[.)]?\s+)?"
CONDITIONAL_HEADING = re.compile(
    r"^\s*(?:\d+(?:\.\d+)*[.)]?\s+)?(?:если|при|в случае|для|за исключением)\s+[^.!?]+:\s*$", re.I,
)
CLAUSE_BREAK = re.compile(r"(?<=[.!?])\s+|(?:\n[ \t]*){2,}|\n(?=[ \t]*\d+(?:\.\d+)*[.)][ \t]+)")
PREPARATION_CUE = re.compile(r"\b(?:готовит|подготавливает|подготовить|подготовк[ауие])\s+ответ\w*\b", re.I)
PRIMARY_CUE = re.compile(r"\bпервичн\w*\s+обращени\w*\b", re.I)
DEADLINE = re.compile(
    rf"{NUMBERING}(?P<actor>{ACTOR})\s+{PREPARES}\s+на\s+первичное\s+обращение\s*[,—–-]?\s*"
    rf"(?:(?P<anchor_before>{REGISTRATION})\s+)?"
    r"(?:в\s+течение|в\s+срок(?:\s+не\s+более)?|не\s+позднее(?:\s+(?:чем\s+)?через)?)\s+"
    r"(?P<days>[0-9]{1,6})\s+(?P<unit>календарн(?:ых|ого|ый)|рабоч(?:их|его|ий))\s+"
    rf"(?:дней|дня|день)(?:\s+(?P<anchor_after>{REGISTRATION}))?\s*\.?",
    re.I,
)


class PackageCheckRequest(BaseModel):
    draft_id: str = Field(min_length=1)
    instruction_id: str = Field(min_length=1)


class PackageVersion(BaseModel):
    document_id: str
    title: str
    pdf_sha256: str
    evidence_sha256: str


class DeadlineEvidence(BaseModel):
    role: Role
    document_id: str
    page: int
    quote: str
    pdf_url: str


class PackageCheck(BaseModel):
    ready: bool
    status: Literal["not_checked", "mismatch", "match", "needs_review"] = "not_checked"
    draft: PackageVersion | None
    instruction: PackageVersion | None
    reason: str
    next_action: str
    evidence: list[DeadlineEvidence] = Field(default_factory=list)


@dataclass(frozen=True)
class Deadline:
    actor: str
    days: int
    unit: Literal["calendar", "working"]


@dataclass(frozen=True)
class DeadlineReading:
    deadline: Deadline | None
    evidence: list[DeadlineEvidence]
    problem: str = ""


def package_version(document: Document | None) -> PackageVersion | None:
    if document is None:
        return None
    pdf_sha256, evidence_sha256 = review_version(document)
    return PackageVersion(
        document_id=document.entry.id,
        title=document.entry.title,
        pdf_sha256=pdf_sha256,
        evidence_sha256=evidence_sha256,
    )


def package_readiness(draft: Document | None, instruction: Document | None) -> PackageCheck:
    draft_version = package_version(draft)
    instruction_version = package_version(instruction)
    versions = {"draft": draft_version, "instruction": instruction_version}
    if draft is None or instruction is None:
        return PackageCheck(
            **versions, ready=False, reason="Для проверки нужны два PDF.",
            next_action="Выберите или загрузите два PDF.",
        )
    if draft.entry.id == instruction.entry.id:
        return PackageCheck(
            **versions, ready=False, reason="Дважды выбран один PDF.",
            next_action="Выберите два разных PDF.",
        )

    waiting = [
        label for document, version, label in [
            (draft, draft_version, FILE_LABELS["draft"]),
            (instruction, instruction_version, FILE_LABELS["instruction"]),
        ]
        if version is None or document.ocr is None or document.ocr.sha256 != version.pdf_sha256
    ]
    if waiting:
        return PackageCheck(
            **versions, ready=False,
            reason=f"Нет OCR для текущей версии следующих файлов: «{'», «'.join(waiting)}».",
            next_action="Распознайте указанные PDF и дождитесь завершения.",
        )
    return PackageCheck(
        **versions, ready=True, reason="Оба PDF готовы к проверке.",
        next_action="Запустите проверку срока.",
    )


def read_deadline(document: Document, role: Role, *, page_count: int | None = None) -> DeadlineReading:
    ocr = document.ocr
    if ocr is None:
        return DeadlineReading(None, [], "нет сохранённого OCR.")
    try:
        if page_count is None:
            page_count = pdf_page_count(document.path)
    except RuntimeError as error:
        return DeadlineReading(None, [], f"не удалось проверить охват PDF. {error}")
    except OSError:
        return DeadlineReading(None, [], "не удалось прочитать PDF для проверки охвата.")

    page_text = {
        page.number: "\n".join(
            fragment.text for fragment in sorted(page.fragments, key=lambda fragment: fragment.line)
        )
        for page in ocr.pages
    }
    expected = set(range(1, page_count + 1))
    if len(page_text) != len(ocr.pages) or page_text.keys() - expected:
        return DeadlineReading(None, [], "в OCR повторяются страницы или указаны неверные номера.")
    missing = sorted(expected - {page for page, text in page_text.items() if text.strip()})
    if missing:
        return DeadlineReading(None, [], f"в OCR нет текста на страницах {', '.join(map(str, missing))}.")

    candidates = []
    for page, text in sorted(page_text.items()):
        for clause in CLAUSE_BREAK.split(text):
            quote = clause.strip()
            normalized = " ".join(quote.split())
            if PREPARATION_CUE.search(normalized) and PRIMARY_CUE.search(normalized):
                candidates.append(DeadlineEvidence(
                    role=role, document_id=document.entry.id, page=page, quote=quote,
                    pdf_url=f"/api/v1/library/{document.entry.id}/pdf#page={page}",
                ))

    if not candidates:
        return DeadlineReading(None, [], "не найден пункт о подготовке ответа на первичное обращение.")
    if len(candidates) > 1:
        pages = ", ".join(str(page) for page in sorted({candidate.page for candidate in candidates}))
        return DeadlineReading(None, candidates[:2], f"найдено несколько подходящих пунктов на страницах {pages}.")

    deadline, _ = parse_deadline(candidates[0].quote)
    if deadline is None:
        return DeadlineReading(
            None, candidates, "не удалось однозначно прочитать исполнителя, срок или начало отсчёта.",
        )
    return DeadlineReading(deadline, candidates)


def parse_deadline(quote: str) -> tuple[Deadline | None, str | None]:
    match = DEADLINE.fullmatch(" ".join(quote.split()))
    if match is None or bool(match["anchor_before"]) == bool(match["anchor_after"]):
        return None, None
    return Deadline(
        actor=match["actor"].casefold().replace("ё", "е"),
        days=int(match["days"]),
        unit="calendar" if match["unit"].casefold().startswith("календарн") else "working",
    ), match["point"]


def compare_package_deadlines(draft: Document, instruction: Document, check: PackageCheck) -> PackageCheck:
    draft_reading = read_deadline(draft, "draft")
    instruction_reading = read_deadline(instruction, "instruction")
    draft_deadline, instruction_deadline = draft_reading.deadline, instruction_reading.deadline
    status = "needs_review"
    next_action = "Сверьте условия по PDF и при необходимости выберите или распознайте файл повторно."

    if draft_deadline is None or instruction_deadline is None:
        reason = " ".join(
            f"{label} — {reading.problem}"
            for label, reading in [
                (FILE_LABELS["draft"], draft_reading), (FILE_LABELS["instruction"], instruction_reading),
            ]
            if reading.problem
        )
    elif draft_deadline.actor != instruction_deadline.actor:
        reason = "В пунктах указаны разные исполнители. Совпадение обязанности не подтверждено."
    elif draft_deadline.unit != instruction_deadline.unit:
        reason = "В одном пункте указаны рабочие дни, в другом — календарные. Нужна ручная сверка."
    else:
        unit = "календарных" if draft_deadline.unit == "calendar" else "рабочих"
        if draft_deadline.days == instruction_deadline.days:
            status = "match"
            reason = f"Совпадает количество {unit} дней — {draft_deadline.days}."
            next_action = "Откройте обе цитаты, чтобы сверить пункты."
        else:
            status = "mismatch"
            reason = (
                f"Количество {unit} дней в проекте — {draft_deadline.days}, "
                f"в инструкции — {instruction_deadline.days}."
            )
            next_action = "Сверьте срок в инструкции с проектом. После исправления замените PDF инструкции."
    return check.model_copy(update={
        "status": status, "reason": reason, "next_action": next_action,
        "evidence": draft_reading.evidence + instruction_reading.evidence,
    })
