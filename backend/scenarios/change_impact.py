import re
from dataclasses import dataclass
from threading import Event

from ..checks.package_deadline import Deadline, PREPARATION_CUE, PRIMARY_CUE, parse_deadline
from ..core.ocr import check_interrupted
from ..core.revisions import RevisionCoverageError, RevisionLine, compare_revision_lines, revision_lines
from .documents import Selected, make_source
from .models import DocumentCoverage, PdfLocation, Source
from .results import Output


ROLE_LABELS = ("Старая редакция", "Новая редакция", "Инструкция")
NUMBERED_PARAGRAPH = re.compile(r"\s*(?:\d+(?:\.\d+)*[.)]|\d+(?:\.\d+)+)\s+")
CONDITIONAL_HEADING = re.compile(
    r"^\s*(?:\d+(?:\.\d+)*[.)]?\s+)?(?:если|при|в случае|для|за исключением)\s+[^.!?]+:\s*$", re.I,
)


@dataclass(frozen=True)
class Clause:
    source: Source
    deadline: Deadline | None
    point: str | None
    lines: tuple[str, ...]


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


def read_clauses(document: Selected, output: Output, cancel: Event) -> tuple[list[RevisionLine], list[Clause], str]:
    try:
        lines = revision_lines(document.pdf)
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
        candidates = []
        uncitable = 0
        conditional_context = False
        for parts in paragraphs(document):
            check_interrupted(cancel)
            quote = "\n".join(fragment.text for _, fragment in parts).strip()
            normalized = " ".join(quote.split())
            conditional_context |= bool(CONDITIONAL_HEADING.fullmatch(normalized))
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
            candidates.append(Clause(source, deadline if point and not conditional_context else None, point,
                                     tuple(fragment.text for _, fragment in parts)))
        pages = lines[-1].page if lines else 0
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


def needs_review(output: Output, reason: str, sources=()):
    output.state = "partial"
    output.summary = "Нужна сверка"
    output.add("needs_review", output.summary, reason, sources, code="change_impact_needs_review")


def select_clause(document, role, output, cancel, actor=None):
    lines, clauses, reason = read_clauses(document, output, cancel)
    if actor is not None:
        relevant = [item for item in clauses if item.deadline is None or item.deadline.actor == actor]
        if clauses and not relevant:
            reason = reason or "В пункте указан другой исполнитель."
        clauses = relevant
    if not reason:
        if len(clauses) > 1:
            pages = ", ".join(map(str, sorted({item.source.location.page for item in clauses})))
            reason = f"Найдено несколько подходящих пунктов на страницах {pages}."
        elif not clauses:
            reason = "Не найден пункт о подготовке ответа на первичное обращение."
        elif clauses[0].deadline is None:
            reason = "Не удалось подтвердить номер пункта, исполнителя, срок, отсчёт от регистрации или условия применения."
    if reason:
        return lines, None, f"{role}. {reason}", [item.source for item in clauses[:2]]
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

    changes = compare_revision_lines(before, after).changes
    old_lines = {(line.page, line.text) for change in changes for line in change.before}
    new_lines = {(line.page, line.text) for change in changes for line in change.after}
    if not (old_lines.intersection((old.source.location.page, line) for line in old.lines)
            and new_lines.intersection((new.source.location.page, line) for line in new.lines)):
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
    if actual.days == current.days:
        output.summary = "Срок согласован"
        output.add("confirmed", output.summary,
                   f"В новой редакции и п. {instruction.point} инструкции указан срок {duration(current.days, current.unit)}.",
                   sources, code="change_impact_aligned")
    elif actual.days == previous.days:
        output.summary = (f"Сверьте п. {instruction.point} инструкции «{instruction.source.title}»: "
                          "срок подготовки ответа на первичное обращение в проекте изменился "
                          f"с {previous.days} до {duration(current.days, current.unit, genitive=True)}, "
                          f"а в инструкции осталось {actual.days}.")
        output.add("confirmed", output.summary, sources=sources, code="change_impact_outdated_deadline")
    else:
        return needs_review(output, f"В п. {instruction.point} инструкции указан третий срок "
                            f"({duration(actual.days, actual.unit)}).", sources)
