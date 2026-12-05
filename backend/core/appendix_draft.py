import argparse
import os
import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Optional

from ..checks.completeness import (
    ACT, ACT_NUMBER, HEADING, NUMBER_SIGN, REFERENCE, TO_ACT, TO_ORDER, TO_THIS_ORDER,
    UNNUMBERED_HEADING, UNNUMBERED_REFERENCE, Mark, ReviewPacket,
)
from .ocr import DocumentOcr, Fragment


HEADING_START = re.compile(r"^\s*приложение\b(?!\s*:)", re.I)
HEADING_PREFIX = re.compile(r"^\s*[пг]рилож", re.I)
PAGE_MARK = re.compile(r"^\s*(?:\d+(?:\s*/\s*\d+)?|СИНТЕТИЧЕСКИЙ ПРИМЕР(?:\s+\d+\s*/\s*\d+)?)\s*$", re.I)
ORDER_TITLE = re.compile(r"^\s*порядок\s+(?P<name>[а-яё][а-яё -]{3,110})\s*$", re.I)
REFERENCE_CUE = re.compile(rf"\bприложени(?:ю|и|е|я|ем)\s*{NUMBER_SIGN}", re.I)
MORE_NUMBERS = re.compile(
    rf"\s*(?:(?:[,–—-]|\bи(?:ли)?\b)\s*(?:{NUMBER_SIGN})?|;\s*{NUMBER_SIGN})\s*\d",
    re.I,
)
PARENT_CUE = re.compile(r"\s*к\s+\S", re.I)
THIS_ACT_REFERENCE = re.compile(rf"(?:{TO_ACT.pattern}|к настоящему постановлению)(?=\s*[.)]|\s*\Z)", re.I)
ACT_TITLE = re.compile(r"^\s*(?:учебное\s+)?постановление\b", re.I | re.M)
OPENING_NUMBER = re.compile(
    rf"\s*(?:(?:от\s+)?(?:\d{{1,2}}\s+[а-яё]+\s+\d{{4}}|\d{{1,2}}\.\d{{1,2}}\.\d{{4}})"
    rf"\s*(?:г\.\s*)?)?{NUMBER_SIGN}\s*([0-9][\w/-]*)\b", re.I,
)


@dataclass(frozen=True)
class HeadingDraft:
    fragments: list[Fragment]
    number: Optional[str]
    act_number: Optional[str]
    scope: Optional[str]


def heading_at_page_start(fragments: list[Fragment]) -> Optional[HeadingDraft]:
    start = 0
    while start < min(3, len(fragments)) and PAGE_MARK.fullmatch(fragments[start].text):
        start += 1
    nearby = fragments[start:start + 5]
    if not nearby:
        return None

    text = " ".join(fragment.text for fragment in nearby)
    first = nearby[0].text
    heading_cue = HEADING_START.match(first)
    number = HEADING.match(text) if heading_cue else None
    # A parent clause at the beginning of a page can survive when OCR lost the heading itself.
    if not heading_cue and not (
        TO_ACT.match(first.lstrip()) or TO_ORDER.match(first.lstrip())
        or (HEADING_PREFIX.match(first) and len(nearby) > 1
            and (TO_ACT.match(nearby[1].text.lstrip()) or TO_ORDER.match(nearby[1].text.lstrip())))
    ):
        return None

    qualifier_start = (
        number.end() if number
        else heading_cue.end() if heading_cue and UNNUMBERED_HEADING.match(text)
        else len(first) if (heading_cue or HEADING_PREFIX.match(first)) and len(nearby) > 1
        else 0
    )
    qualifier = text[qualifier_start:].lstrip()
    qualifier_offset = len(text) - len(qualifier)
    if act := TO_ACT.match(qualifier):
        citation = ACT_NUMBER.search(qualifier, act.end())
        end = qualifier_offset + (citation.end() if citation else act.end())
        return HeadingDraft(
            fragments_through(nearby, end), normalized_number(number), citation[1] if citation else None, ACT,
        )
    if order := TO_ORDER.match(qualifier):
        return HeadingDraft(
            fragments_through(nearby, qualifier_offset + order.end()), normalized_number(number), None, "order",
        )
    # Retain uncertain headings for the reviewer without attributing them to a parent.
    return HeadingDraft(fragments_through(nearby, number.end()) if number else nearby[:1], None, None, None)


def normalized_number(match: Optional[re.Match]) -> Optional[str]:
    return (match[1].lstrip("0") or None) if match else None


def fragments_through(fragments: list[Fragment], end: int) -> list[Fragment]:
    offset = 0
    for index, fragment in enumerate(fragments):
        offset += len(fragment.text) + 1
        if end < offset:
            return fragments[:index + 1]
    return fragments


def references_on_page(fragments: list[Fragment], parent_id: Optional[str]) -> list[Mark]:
    marks = []
    for index, fragment in enumerate(fragments):
        nearby = fragments[index:index + 3]
        text = " ".join(part.text for part in nearby)
        cues = [cue for cue in REFERENCE_CUE.finditer(text) if cue.start() < len(fragment.text)]
        unnumbered = [match for match in UNNUMBERED_REFERENCE.finditer(text) if match.start() < len(fragment.text)]
        if not cues and not unnumbered:
            continue
        matches = [REFERENCE.match(text, cue.start()) for cue in cues]
        ends = [match.end() if match else cue.end() for cue, match in zip(cues, matches)]
        end = max([*ends, *(match.end() for match in unnumbered)])
        tail = text[end:]
        parent = None
        if len(cues) == 1 and not unnumbered and normalized_number(matches[0]) and not MORE_NUMBERS.match(tail):
            suffix = tail.lstrip(" ,\t\r\n")
            qualifier = TO_THIS_ORDER.match(suffix)
            if qualifier:
                end += len(tail) - len(suffix) + qualifier.end()
                if parent_id != ACT:
                    parent = parent_id
            elif parent_id == ACT and (act := THIS_ACT_REFERENCE.match(suffix)):
                parent = ACT
                end += len(tail) - len(suffix) + act.end()
            elif parent_id == ACT and not PARENT_CUE.match(suffix):
                parent = ACT
        elif not cues and len(unnumbered) == 1:
            if TO_THIS_ORDER.search(unnumbered[0][0]):
                parent = parent_id if parent_id != ACT else None
            elif parent_id == ACT:
                parent = ACT
        marks.append(Mark(
            fragment_ids=[part.fragment_id for part in fragments_through(nearby, end)],
            parent_id=parent,
        ))
    return marks


def infer_act_number(document: DocumentOcr) -> Optional[str]:
    first_page = next((page for page in document.pages if page.number == 1), None)
    if not first_page:
        return None
    opening = "\n".join(fragment.text for fragment in first_page.fragments[:6])
    title = ACT_TITLE.search(opening)
    citation = OPENING_NUMBER.match(opening, title.end()) if title else None
    return citation[1] if citation else None


def prepare_draft(document: DocumentOcr, act_number: Optional[str] = None) -> ReviewPacket:
    pages = sorted(document.pages, key=lambda page: page.number)
    page_numbers = [page.number for page in pages]
    if any(page < 1 for page in page_numbers) or len(set(page_numbers)) != len(page_numbers):
        raise ValueError("В OCR есть повторяющиеся или недопустимые номера страниц.")
    fragment_ids = [fragment.fragment_id for page in pages for fragment in page.fragments]
    if (ACT in fragment_ids or not all(fragment_id.strip() for fragment_id in fragment_ids)
            or len(set(fragment_ids)) != len(fragment_ids)):
        raise ValueError("В OCR есть повторяющиеся или недопустимые ID фрагментов.")

    expected_act = act_number.strip().casefold() if act_number else None
    page_headings = [heading_at_page_start(page.fragments) for page in pages]
    root_counts = Counter(
        heading.number for heading in page_headings
        if heading and heading.scope == ACT and heading.number
        and heading.act_number and heading.act_number.casefold() == expected_act
    )
    active_section = None
    opening_number = infer_act_number(document)
    if opening_number and opening_number.casefold() == expected_act:
        active_section = ACT
    previous_page = 0
    references, headings = [], []
    for page, heading in zip(pages, page_headings):
        if page.number != previous_page + 1 or not any(fragment.text.strip() for fragment in page.fragments):
            active_section = None
        previous_page = page.number

        fragments = page.fragments
        if heading:
            heading_ids = [part.fragment_id for part in heading.fragments]
            parent = None
            if heading.scope == ACT:
                active_section = None
                if (heading.number and heading.act_number
                        and heading.act_number.casefold() == expected_act):
                    parent = ACT
                    if root_counts[heading.number] == 1:
                        active_section = heading_ids[0]
            elif heading.scope == "order":
                if heading.number and active_section != ACT:
                    parent = active_section
            else:
                active_section = None
            marker = None
            if parent == ACT and active_section == heading_ids[0]:
                first_body = next((i + 1 for i, part in enumerate(fragments)
                                   if part.fragment_id == heading_ids[-1]), len(fragments))
                if first_body < len(fragments) and (title := ORDER_TITLE.fullmatch(fragments[first_body].text)):
                    marker = title["name"].strip()
                    heading_ids.append(fragments[first_body].fragment_id)
            headings.append(Mark(fragment_ids=heading_ids, parent_id=parent, section_marker=marker))
            heading_ids_set = set(heading_ids)
            fragments = [fragment for fragment in fragments if fragment.fragment_id not in heading_ids_set]
        references.extend(references_on_page(fragments, active_section))

    return ReviewPacket(
        sha256=document.sha256, reviewed_pages=[], heading_inventory_complete=False,
        references=references, headings=headings, proposal={},
    )


def write_new_file(output: Path, text: str) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    temporary = NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete=False)
    temporary_path = Path(temporary.name)
    try:
        with temporary:
            temporary.write(text)
        # A same-directory link publishes the complete file without replacing an existing draft.
        os.link(temporary_path, output)
    finally:
        temporary_path.unlink(missing_ok=True)


def main() -> None:
    parser = argparse.ArgumentParser(description="Собрать черновик разметки приложений из сохранённого OCR.")
    parser.add_argument("ocr", type=Path, help="Сохранённый OCR в JSON")
    parser.add_argument("output", type=Path, help="Путь к новому JSON черновика")
    parser.add_argument("--act-number", help="Номер постановления из карточки документа")
    args = parser.parse_args()
    try:
        ocr = DocumentOcr.model_validate_json(args.ocr.read_text(encoding="utf-8-sig"))
        draft = prepare_draft(ocr, args.act_number)
        write_new_file(args.output, draft.model_dump_json(indent=2, exclude_unset=True) + "\n")
    except FileExistsError:
        parser.exit(1, f"Файл уже существует: {args.output}\n")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(f"Черновик: {len(draft.references)} ссылок, {len(draft.headings)} заголовков. {args.output}")


if __name__ == "__main__":
    main()
