import hashlib
import os
import re
from bisect import bisect_left
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal, Optional, Union

from pydantic import BaseModel, Field

from ..core.appendix_links import resolve_appendix_links
from ..core.document_relationships import normalize_title
from ..core.document_search import DATE, document_date
from ..core.library import Document, library_path
from ..core.ocr import pdf_page_count
from ..deepseek import (
    Fragment as ModelFragment, IncompleteModelResponse, ModelResponse, ModelUnavailable, request_json,
)
from ..schemas import Check, Evidence, Position


ACT = "act"
UNNUMBERED = "unnumbered"
Designation = Union[int, Literal["unnumbered"]]
NUMBER_SIGN = r"(?:№|\.?\s*[nmнму]\s*2|[nн][qоo])"
ACT_NUMBER = re.compile(rf"{NUMBER_SIGN}\s*([\w/-]+)", re.I)
ACT_DATE_BEFORE_NUMBER = re.compile(rf"\bот\s+{DATE.pattern}\s*(?:г(?:ода)?\.?\s*)?\Z", re.I)
ACT_DATE_AFTER_NUMBER = re.compile(rf"\s+от\s+{DATE.pattern}", re.I)
REFERENCE = re.compile(rf"\bприложени(?:ю|и|е|я|ем)\s*{NUMBER_SIGN}\s*(\d+)\b", re.I)
HEADING = re.compile(rf"^\s*приложение\s*(?:{NUMBER_SIGN})?\s*(\d+)\b", re.I)
TO_ACT = re.compile(r"\bк\s+постановлению\b", re.I)
TO_ORDER = re.compile(r"\bк\s+порядку\b", re.I)
TO_THIS_ORDER = re.compile(r"\bк\s+настоящ(?:ему|им)\s+порядк(?:у|ам)\b", re.I)
TO_THIS_ACT = re.compile(r"\bк\s+настоящему\s+постановлению\b", re.I)
UNNUMBERED_REFERENCE = re.compile(
    rf"\b(?:согласно\s+приложению|в\s+приложении(?=\s+{TO_THIS_ACT.pattern}))"
    rf"(?:\s+{TO_THIS_ACT.pattern}|\s+{TO_THIS_ORDER.pattern}(?:\s+и\s+условиям)?)?"
    rf"(?!\s*(?:,\s*)?{NUMBER_SIGN})"
    r"(?=\s*[.,;)]|\s*\Z)", re.I,
)
UNNUMBERED_HEADING = re.compile(rf"^\s*приложение\s+(?:{TO_ACT.pattern}|{TO_ORDER.pattern})", re.I)


class Mark(BaseModel):
    fragment_ids: list[str] = Field(min_length=1)
    parent_id: Optional[str] = None
    verified_text: Optional[str] = Field(default=None, min_length=1)
    section_marker: Optional[str] = Field(default=None, min_length=1)
    unnumbered: bool = False


class ReviewPacket(BaseModel):
    sha256: str = Field(pattern=r"^[a-f0-9]{64}$")
    reviewed_pages: list[int]
    heading_inventory_complete: bool = False
    references: list[Mark]
    headings: list[Mark]
    proposal: dict[str, Any]


@dataclass(frozen=True)
class LocatedMark:
    mark: Mark
    page: int
    offset: int
    text: str

    @property
    def id(self) -> str:
        return self.mark.fragment_ids[0]

    @property
    def position(self) -> tuple[int, int]:
        return self.page, self.offset


def locate_marks(document: Document, packet: ReviewPacket) -> dict[str, LocatedMark]:
    fragments = {}
    for page in document.ocr.pages:
        for offset, fragment in enumerate(page.fragments):
            if fragment.fragment_id in fragments:
                raise ValueError("В OCR повторяется ID фрагмента.")
            fragments[fragment.fragment_id] = (page.number, offset, fragment.text)

    located = {}
    for mark in [*packet.references, *packet.headings]:
        key = mark.fragment_ids[0]
        if key in located:
            raise ValueError("Один фрагмент описан несколькими отметками разметки.")
        if any(fragment_id not in fragments for fragment_id in mark.fragment_ids):
            # The caller reports the exact missing source page when coverage is incomplete.
            continue
        span = [fragments[fragment_id] for fragment_id in mark.fragment_ids]
        page, start, _ = span[0]
        if [(number, offset) for number, offset, _ in span] != [
            (page, start + index) for index in range(len(span))
        ]:
            raise ValueError("Цитата разметки должна состоять из соседних фрагментов одной страницы.")
        quote = mark.verified_text or "\n".join(line for _, _, line in span)
        located[key] = LocatedMark(mark, page, start, quote)
    return located


def coverage_gap(
    document: Document, packet: ReviewPacket, page_count: int, *, require_review: bool = True,
) -> Optional[str]:
    expected = set(range(1, page_count + 1))
    ocr_pages = [page.number for page in document.ocr.pages]
    with_text = {page.number for page in document.ocr.pages if any(line.text.strip() for line in page.fragments)}
    for numbers in (ocr_pages, packet.reviewed_pages):
        if len(set(numbers)) != len(numbers) or set(numbers) - expected:
            return "В сведениях об охвате есть повторяющиеся или недопустимые страницы."
    missing_ocr = expected - with_text
    if missing_ocr:
        return f"Неполный OCR: нет текста на страницах PDF {', '.join(map(str, sorted(missing_ocr)))}."
    missing_review = expected - set(packet.reviewed_pages)
    if require_review and missing_review:
        return f"Не подтверждён просмотр страниц PDF {', '.join(map(str, sorted(missing_review)))}."
    return None


def evidence(document: Document, span: LocatedMark, side: Literal["reference", "appendix", "context"]) -> Evidence:
    locator = f"Страница PDF {span.page}"
    if span.mark.verified_text is not None:
        locator += ", текст сверен с изображением"
    return Evidence(
        side=side, fragment_id=span.id, source=document.path.name, locator=locator, quote=span.text,
        pdf_url=f"/api/v1/library/{document.entry.id}/pdf#page={span.page}",
    )


def appendices(
    document: Document, packet: ReviewPacket, page_count: int, *,
    automatic: bool = False, mock: bool = True, model_error: str = "",
) -> list[Check]:
    located = locate_marks(document, packet)
    gap = coverage_gap(document, packet, page_count, require_review=not automatic)
    headings = [located[mark.fragment_ids[0]] for mark in packet.headings if mark.fragment_ids[0] in located]
    heading_designations = {heading.id: designation(heading, heading=True) for heading in headings}

    def refers_to_act(heading: LocatedMark) -> bool:
        parent = TO_ACT.search(heading.text)
        if not parent or not document.entry.number:
            return False
        cited_number = ACT_NUMBER.search(heading.text, pos=parent.end())
        if not cited_number or cited_number[1].casefold() != document.entry.number.casefold():
            return False
        if heading_designations[heading.id] != UNNUMBERED:
            return True
        cited_date = ACT_DATE_BEFORE_NUMBER.search(heading.text[parent.end():cited_number.start()])
        if cited_date is None:
            cited_date = ACT_DATE_AFTER_NUMBER.match(heading.text, pos=cited_number.end())
        return bool(
            document.entry.date and cited_date and document_date(cited_date[1]) == document.entry.date
        )

    # Each top-level heading defines the start of its own section in PDF order.
    roots = sorted(
        (heading for heading in headings if heading.mark.parent_id == ACT
         and heading_designations[heading.id] is not None and refers_to_act(heading)),
        key=lambda heading: heading.position,
    )
    root_positions = [root.position for root in roots]
    root_designations = [heading_designations[root.id] for root in roots]
    markers = [normalize_title(root.mark.section_marker or "") for root in roots]

    def parent_key(span: LocatedMark, *, heading: bool) -> Optional[str]:
        parent = span.mark.parent_id
        index = bisect_left(root_positions, span.position) - 1
        if parent == ACT:
            if heading:
                return ACT if span.position in root_positions else None
            return ACT if index < 0 and not TO_THIS_ORDER.search(span.text) else None
        if index < 0 or parent != roots[index].id or root_designations.count(root_designations[index]) != 1:
            return None
        if heading:
            marker = markers[index]
            if (not marker or markers.count(marker) != 1 or not TO_ORDER.search(span.text)
                    or not contains_phrase(roots[index].text, marker) or not contains_phrase(span.text, marker)):
                return None
        elif not TO_THIS_ORDER.search(span.text):
            return None
        return parent

    heading_keys = {
        heading.id: (heading_designations[heading.id], parent_key(heading, heading=True))
        for heading in headings
    }
    catalog_uncertain = (len(headings) != len(packet.headings)
                         or any(None in key for key in heading_keys.values()))
    resolution = resolve_appendix_links(
        document.ocr, ModelResponse(mock=mock, data=packet.proposal),
        selected_fragment_ids=frozenset(located),
    )
    reference_ids = {mark.fragment_ids[0] for mark in packet.references}
    heading_ids = {mark.fragment_ids[0] for mark in packet.headings}
    proposed: dict[str, set[str]] = {}
    for candidate in resolution.candidates:
        ref_id, header_id = candidate.reference.fragment_id, candidate.appendix.fragment_id
        if ref_id not in reference_ids or header_id not in heading_ids:
            resolution.review_reasons.append("Предложение модели перепутало ссылку и заголовок.")
        else:
            proposed.setdefault(ref_id, set()).add(header_id)
    if not resolution.unmatched_reference_ids <= reference_ids:
        resolution.review_reasons.append("Модель отметила отсутствие для фрагмента без ссылки.")

    rows = []
    for mark in packet.references:
        ref_id = mark.fragment_ids[0]
        ref = located.get(ref_id)
        if ref is None:
            rows.append(review(document, gap or "Фрагмент ссылки отсутствует в сохранённом OCR."))
            continue
        expected = designation(ref, heading=False)
        parent = parent_key(ref, heading=False)
        unsure_unnumbered = expected is None and (ref.mark.unnumbered or bool(UNNUMBERED_REFERENCE.search(ref.text)))
        if expected is None:
            label = "Возможная ссылка на приложение без номера" if unsure_unnumbered else "Ссылка с неустановленным номером"
        else:
            label = f"Приложение {designation_text(expected)}"
            if parent == ACT:
                label += " к постановлению"
            elif parent:
                label += f" к порядку из приложения {designation_text(heading_keys[parent][0])}"
        matching = {
            key for key, value in heading_keys.items()
            if expected is not None and parent is not None and value == (expected, parent)
        }
        suggested = proposed.get(ref_id, set())
        unmatched = ref_id in resolution.unmatched_reference_ids
        sources = [evidence(document, ref, "reference")]
        sources.extend(
            evidence(document, heading, "appendix")
            for heading in sorted(headings, key=lambda span: span.position)
            if heading.id in matching | suggested
        )
        if parent and parent != ACT:
            sources.append(evidence(document, located[parent], "context"))
        row = review(document, "", label=label, sources=sources)
        if gap:
            row.reason = gap
        elif expected is None:
            row.reason = (
                "Нужно сверить по PDF, что ссылка ведёт к приложению без номера."
                if unsure_unnumbered else "В ссылке не удалось однозначно прочитать номер приложения."
            )
        elif parent is None:
            row.reason = "Не удалось подтвердить родительский раздел ссылки."
        elif model_error:
            row.reason = model_error
        elif resolution.review_reasons:
            row.reason = resolution.review_reasons[0]
        elif len(matching) > 1 or len(suggested) > 1 or (suggested and unmatched):
            row.reason = "Найдено несколько подходящих заголовков или противоречивых кандидатов."
        elif suggested and suggested != matching:
            row.reason = (
                "У предложенного заголовка не подтверждены обозначение без номера или связь с тем же родителем."
                if expected == UNNUMBERED else "У предложенного заголовка отличается номер или родительский раздел."
            )
        elif catalog_uncertain:
            row.reason = "Есть заголовок с неподтверждённым номером, родительским разделом или фрагментом OCR."
        elif not automatic and not packet.heading_inventory_complete:
            row.reason = "Не подтверждена полнота перечня заголовков приложений."
        elif suggested:
            row.status = "pass"
            row.found_page = located[next(iter(suggested))].page
            row.reason = (
                "Ссылка и единственный заголовок без номера относятся к одному родительскому разделу."
                if expected == UNNUMBERED else "Номер и родительский раздел совпали. Найден один подтверждённый заголовок."
            )
        elif automatic and not matching:
            row.reason = "В OCR нет однозначного заголовка. Отсутствие приложения требует ручной сверки PDF."
        elif unmatched and not matching and expected == UNNUMBERED:
            row.reason = "Не подтверждён подходящий заголовок без номера. Нужно сверить обозначение и родителя по PDF."
        elif unmatched and not matching:
            row.status = "mismatch"
            row.reason = f"Проверены все {page_count} физические страницы PDF. Подходящий заголовок отсутствует."
            row.evidence.append(Evidence(
                side="context", fragment_id=f"coverage:{packet.sha256}", source=document.path.name,
                locator=f"Страницы PDF 1–{page_count}",
                quote="Все страницы сверены. В разметке заголовков нет приложения с данным номером и родителем.",
                pdf_url=f"/api/v1/library/{document.entry.id}/pdf",
            ))
        elif unmatched:
            row.reason = "Модель не нашла связь, хотя в разметке есть подходящий заголовок."
        else:
            row.reason = "Ответ модели не подтверждает связь по этой ссылке."
        rows.append(row)
    empty_reason = "В OCR не удалось выделить пронумерованные ссылки на приложения." if automatic else (
        "В разметке нет ссылок на приложения для проверки."
    )
    return rows or [review(document, gap or empty_reason)]


def designation(span: LocatedMark, *, heading: bool) -> Optional[Designation]:
    numeric = number(HEADING if heading else REFERENCE, span.text)
    unnumbered_pattern = UNNUMBERED_HEADING if heading else UNNUMBERED_REFERENCE
    unnumbered_matches = list(unnumbered_pattern.finditer(span.text))
    if span.mark.unnumbered:
        if span.mark.verified_text and numeric is None and len(unnumbered_matches) == 1:
            return UNNUMBERED
        return None
    return numeric if not unnumbered_matches else None


def designation_text(value: Designation) -> str:
    return "без номера" if value == UNNUMBERED else f"№ {value}"


def number(pattern: re.Pattern, quote: str) -> Optional[int]:
    matches = pattern.findall(quote)
    return int(matches[0]) if len(matches) == 1 and int(matches[0]) > 0 else None


def contains_phrase(text: str, normalized_phrase: str) -> bool:
    return f" {normalized_phrase} " in f" {normalize_title(text)} "


def review(
    document: Document, reason: str, *, label: str = "Ссылки на приложения",
    sources: Optional[list[Evidence]] = None,
) -> Check:
    return Check(
        position=Position(id=document.entry.id, label=document.entry.title),
        characteristic="Комплектность приложений", expected_appendix=label, status="needs_review",
        reason=reason, evidence=sources or [],
    )


def local_proposal(packet: ReviewPacket, located: dict[str, LocatedMark]) -> dict[str, Any]:
    headings: dict[tuple[int, str], list[str]] = {}
    for mark in packet.headings:
        span = located[mark.fragment_ids[0]]
        heading_number = number(HEADING, span.text)
        if heading_number is not None and mark.parent_id:
            headings.setdefault((heading_number, mark.parent_id), []).append(span.id)

    matches, unmatched = [], []
    for mark in packet.references:
        span = located[mark.fragment_ids[0]]
        reference_number = number(REFERENCE, span.text)
        candidates = headings.get((reference_number, mark.parent_id), []) if reference_number and mark.parent_id else []
        if candidates:
            matches.extend({"reference_id": span.id, "appendix_id": candidate} for candidate in candidates)
        else:
            unmatched.append(span.id)
    return {"matches": matches, "unmatched_reference_ids": unmatched}


def model_proposal(document: Document, packet: ReviewPacket) -> Optional[ModelResponse]:
    if os.getenv("DEEPSEEK_MODE") != "live" or os.getenv("DEEPSEEK_DATA_TRANSFER_APPROVED") != "true":
        return None
    marks = [*packet.references, *packet.headings]
    required_ids = {fragment_id for mark in marks for fragment_id in mark.fragment_ids}
    if (not packet.references or not packet.headings or len(marks) > 8
            or not required_ids <= document.entry.approved_fragment_ids):
        return None
    raw_lines = {part.fragment_id: part.text for page in document.ocr.pages for part in page.fragments}
    fragments = [
        ModelFragment(
            fragment_id=mark.fragment_ids[0], text="\n".join(raw_lines[part] for part in mark.fragment_ids),
        )
        for mark in marks
    ]
    if sum(len(fragment.text) for fragment in fragments) > 12000:
        return None
    return request_json(
        fragments, approved_fragment_ids=document.entry.approved_fragment_ids,
        instructions=(
            f"The first {len(packet.references)} fragments are references; the rest are headings. "
            'Return {"matches":[{"reference_id":"...","appendix_id":"..."}],'
            '"unmatched_reference_ids":["..."]}. Link only when both appendix number and '
            "parent section agree. Leave uncertain references out of both arrays."
        ),
    )


def run_completeness(document: Document) -> list[Check]:
    return analyze_completeness(document)[0]


def analyze_completeness(document: Document, *, allow_model: bool = False) -> tuple[list[Check], bool]:
    if document.ocr is None:
        return [review(document, "Для документа нет сохранённого OCR.")], True

    automatic = document.entry.appendix_check is None
    try:
        if automatic:
            from ..core.appendix_draft import infer_act_number, prepare_draft

            if document.entry.number is None:
                document = replace(document, entry=document.entry.model_copy(update={
                    "number": infer_act_number(document.ocr),
                }))
            packet = prepare_draft(document.ocr, document.entry.number)
            packet.proposal = local_proposal(packet, locate_marks(document, packet))
        else:
            try:
                path = library_path().parent / document.entry.appendix_check
                packet = ReviewPacket.model_validate_json(path.read_text(encoding="utf-8-sig"))
            except (OSError, ValueError):
                return [review(document, "Не удалось прочитать локальную разметку комплекта.")], True

        digest = hashlib.sha256()
        with document.path.open("rb") as pdf:
            for chunk in iter(lambda: pdf.read(1024 * 1024), b""):
                digest.update(chunk)
        if packet.sha256 != document.ocr.sha256 or packet.sha256 != digest.hexdigest():
            return [review(document, "Версии PDF, OCR и разметки не совпадают.")], True
        page_count = pdf_page_count(document.path)
        model_error = ""
        response = None
        if allow_model and automatic and not coverage_gap(document, packet, page_count, require_review=False):
            try:
                response = model_proposal(document, packet)
            except (ModelUnavailable, IncompleteModelResponse, PermissionError, ValueError):
                model_error = "Не удалось получить пригодный ответ DeepSeek. Сверьте цитаты вручную."
        if response is not None:
            packet.proposal = response.data
        mock = response is None or response.mock
        return appendices(
            document, packet, page_count, automatic=automatic, mock=mock, model_error=model_error,
        ), mock
    except OSError:
        return [review(document, "Не удалось прочитать оригинал PDF для сверки версии.")], True
    except (ValueError, RuntimeError) as error:
        return [review(document, str(error))], True
