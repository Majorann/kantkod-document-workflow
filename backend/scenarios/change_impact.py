import re
from dataclasses import dataclass
from threading import Event

from ..checks.package_deadline import CONDITIONAL_HEADING, Deadline, PREPARATION_CUE, PRIMARY_CUE, parse_deadline
from ..core.ocr import check_interrupted
from ..core.revisions import RevisionCoverageError, revision_lines, revision_opcodes
from .documents import Selected, make_source
from .models import DocumentCoverage, PdfLocation, Source
from .office import OfficeError, read_office
from .results import Output


ROLE_LABELS = ("Старая редакция", "Новая редакция", "Инструкция")
NUMBERED_PARAGRAPH = re.compile(r"\s*(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+)\s+")


@dataclass(frozen=True)
class Clause:
    source: Source
    deadline: Deadline | None
    point: str | None
    span: range
    condition: Source | None = None


def paragraphs(document: Selected):
    parts = []
    for page in sorted(document.pdf.ocr.pages, key=lambda page: page.number):
        for fragment in sorted(page.fragments, key=lambda fragment: fragment.line):
            if not fragment.text.strip():
                continue
            if parts and NUMBERED_PARAGRAPH.match(fragment.text):
                yield parts
                parts = []
            parts.append((page.number, fragment))
    if parts:
        yield parts


def read_pdf_clauses(document: Selected, output: Output, cancel: Event) -> tuple[list[str], list[Clause], str]:
    try:
        coverage_lines = revision_lines(document.pdf)
    except RevisionCoverageError as error:
        if error.missing_pages:
            pages = ", ".join(map(str, error.missing_pages[:10]))
            extra = f" и ещё {len(error.missing_pages) - 10}" if len(error.missing_pages) > 10 else ""
            reason = f"OCR охватывает не все страницы. Нет текста на страницах {pages}{extra}."
        else:
            reason = "В OCR повторяются страницы или указаны неверные номера."
    except ValueError as error:
        reason = str(error)
    except (OSError, RuntimeError):
        reason = "Не удалось открыть PDF или проверить охват OCR."
    else:
        lines = []
        candidates = []
        uncitable = 0
        condition = None
        for parts in paragraphs(document):
            check_interrupted(cancel)
            start = len(lines)
            lines.extend(fragment.text for _, fragment in parts)
            quote = "\n".join(fragment.text for _, fragment in parts).strip()
            normalized = " ".join(quote.split())
            for condition_page, fragment in parts:
                if CONDITIONAL_HEADING.fullmatch(" ".join(fragment.text.split())):
                    condition = make_source(document, PdfLocation(
                        page=condition_page, fragment_ids=[fragment.fragment_id],
                    ), fragment.text, "ocr")
            if not (PREPARATION_CUE.search(normalized) and PRIMARY_CUE.search(normalized)):
                continue
            page = parts[0][0]
            if parts[-1][0] != page or len(normalized) > 600:
                # Keep the candidate open if the complete quotation cannot be cited on one page.
                uncitable += 1
                continue
            deadline, point = parse_deadline(quote)
            source = make_source(document, PdfLocation(
                page=page, fragment_ids=[fragment.fragment_id for _, fragment in parts],
            ), quote, "ocr")
            candidates.append(Clause(source, deadline if point and condition is None else None, point,
                                     range(start, len(lines)), condition))
        pages = coverage_lines[-1].page if coverage_lines else 0
        output.coverage.documents.append(DocumentCoverage(
            document_id=document.card.id, format="pdf", state="processed",
            total_pages=pages, text_pages=pages, elements_seen=len(lines), elements_selected=len(candidates) + uncitable,
        ))
        problem = ("Нужный пункт занимает несколько страниц или превышает предел цитаты в 600 символов."
                   if uncitable else "")
        return lines, candidates, problem
    output.coverage.documents.append(DocumentCoverage(
        document_id=document.card.id, format="pdf", state="skipped", reason=reason,
    ))
    return [], [], reason


def read_word_clauses(document: Selected, output: Output, cancel: Event) -> tuple[list[str], list[Clause], str]:
    try:
        check_interrupted(cancel)
        passages = read_office(document.path, "docx", strict_word=True)
    except OfficeError as error:
        reason = str(error)
    else:
        reason = "В Word нет доступного текста." if not passages else ""
        if len(passages) > 6000 or sum(len(part.quote) for part in passages) > 400_000:
            reason = "Размер документа превышает лимит сравнения."
    if reason:
        output.coverage.documents.append(DocumentCoverage(
            document_id=document.card.id, format="docx", state="skipped", reason=reason,
        ))
        return [], [], reason

    lines = []
    candidates = []
    uncitable = 0
    condition = None
    for part in passages:
        check_interrupted(cancel)
        index = len(lines)
        lines.append(part.quote)
        normalized = " ".join(part.quote.split())
        if CONDITIONAL_HEADING.fullmatch(normalized):
            condition = make_source(document, part.location, part.quote, "structured")
        if not (PREPARATION_CUE.search(normalized) and PRIMARY_CUE.search(normalized)):
            continue
        if len(normalized) > 600:
            uncitable += 1
            continue
        deadline, point = parse_deadline(part.quote)
        source = make_source(document, part.location, part.quote, "structured")
        candidates.append(Clause(source, None if condition else deadline, point, range(index, index + 1), condition))
    output.coverage.documents.append(DocumentCoverage(
        document_id=document.card.id, format="docx", state="processed",
        elements_seen=len(lines), elements_selected=len(candidates) + uncitable,
    ))
    return lines, candidates, "Нужный абзац Word превышает предел цитаты в 600 символов." if uncitable else ""


def needs_review(output: Output, reason: str, sources=()):
    output.state = "partial"
    output.summary = "Нужна сверка"
    output.add("needs_review", output.summary, reason, sources, code="change_impact_needs_review")


def select_clause(document, role, output, cancel, actor=None):
    reader = read_pdf_clauses if document.card.format == "pdf" else read_word_clauses
    lines, clauses, reason = reader(document, output, cancel)
    if actor is not None:
        relevant = [item for item in clauses if item.deadline is None or item.deadline.actor == actor]
        if clauses and not relevant:
            reason = reason or "В пункте указан другой исполнитель."
        clauses = relevant
    if not reason:
        if len(clauses) > 1:
            if document.card.format == "pdf":
                pages = ", ".join(map(str, sorted({item.source.location.page for item in clauses})))
                reason = f"Найдено несколько подходящих пунктов на страницах {pages}."
            else:
                reason = "В Word найдено несколько подходящих пунктов."
        elif not clauses:
            reason = "Не найден пункт о подготовке ответа на первичное обращение."
        elif clauses[0].condition:
            reason = "Перед пунктом отдельно указаны условия применения. Сверьте, относится ли новый срок к прежней обязанности."
        elif clauses[0].deadline is None:
            required = "номер пункта, " if document.card.format == "pdf" else ""
            reason = f"Не удалось подтвердить {required}исполнителя, срок, отсчёт от регистрации или условия применения."
    if reason:
        return lines, None, f"{role}. {reason}", [
            source for item in clauses[:2] for source in (item.condition, item.source) if source is not None
        ]
    return lines, clauses[0], "", [clauses[0].source]


def duration(days: int, unit: str, *, genitive=False) -> str:
    if days % 100 not in range(11, 15):
        if days % 10 == 1:
            if genitive:
                return f"{days} {'календарного' if unit == 'calendar' else 'рабочего'} дня"
            return f"{days} {'календарный' if unit == 'calendar' else 'рабочий'} день"
        if days % 10 in (2, 3, 4) and not genitive:
            return f"{days} {'календарных' if unit == 'calendar' else 'рабочих'} дня"
    return f"{days} {'календарных' if unit == 'calendar' else 'рабочих'} дней"


def change_impact(documents: list[Selected], output: Output, cancel: Event):
    before, old, reason, sources = select_clause(documents[0], ROLE_LABELS[0], output, cancel)
    if reason:
        return needs_review(output, reason, sources)
    after, new, reason, new_sources = select_clause(documents[1], ROLE_LABELS[1], output, cancel)
    sources += new_sources
    if reason:
        return needs_review(output, reason, sources)
    previous, current = old.deadline, new.deadline
    if previous.actor != current.actor or previous.unit != current.unit:
        return needs_review(output, "В редакциях различается исполнитель или вид дней. Изменение срока той же обязанности не подтверждено.", sources)
    if previous.days == current.days:
        output.summary = "Срок обязанности не изменился"
        output.add("confirmed", output.summary,
                   f"В обеих редакциях указан срок {duration(current.days, current.unit)}.", sources,
                   code="change_impact_unchanged")
        return

    changed = [part for part in revision_opcodes(before, after) if part[0] != "equal"]
    old_changed = any(max(start, old.span.start) < min(stop, old.span.stop) for _, start, stop, _, _ in changed)
    new_changed = any(max(start, new.span.start) < min(stop, new.span.stop) for _, _, _, start, stop in changed)
    if not (old_changed and new_changed):
        return needs_review(output, "Сравнение редакций не подтвердило изменение в найденных пунктах.", sources)

    _, instruction, reason, instruction_sources = select_clause(
        documents[2], ROLE_LABELS[2], output, cancel, actor=current.actor,
    )
    sources += instruction_sources
    if reason:
        return needs_review(output, reason, sources)
    actual = instruction.deadline
    if actual.unit != current.unit:
        return needs_review(output, "В инструкции и редакциях указан разный вид дней.", sources)
    output.coverage.deadline_comparisons = 1
    reference = f"п. {instruction.point}" if instruction.point else "указанный фрагмент"
    location = f"п. {instruction.point}" if instruction.point else "указанном фрагменте"
    if actual.days == current.days:
        output.summary = "Срок согласован"
        output.add("confirmed", output.summary,
                   f"В новой редакции и в {location} инструкции указан срок {duration(current.days, current.unit)}.",
                   sources, code="change_impact_aligned")
    elif actual.days == previous.days:
        output.summary = (f"Сверьте {reference} инструкции «{instruction.source.title}»: "
                          "срок подготовки ответа на первичное обращение в проекте изменился "
                          f"с {previous.days} до {duration(current.days, current.unit, genitive=True)}, "
                          f"а в инструкции осталось {actual.days}.")
        output.add("confirmed", output.summary, sources=sources, code="change_impact_outdated_deadline")
    else:
        return needs_review(output, f"В {location} инструкции указан третий срок "
                            f"({duration(actual.days, actual.unit)}).", sources)
