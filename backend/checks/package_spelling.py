import re
from collections import Counter
from contextlib import closing
from ctypes import c_uint
from functools import lru_cache
from threading import Lock
from typing import Literal

from pydantic import BaseModel, Field

from ..core.library import Document


PAGE_STATE = Literal["ocr_only", "scan", "no_text", "unreadable"]
RUSSIAN_WORD = re.compile(
    r"(?<![\w\u0300-\u036f№@/\\.\-‐‑–—\u00ad])"
    r"[а-яё]{4,32}"
    r"(?![\w\u0300-\u036f@/\\\-‐‑–—\u00ad]|\.\w)"
)
IDENTIFIER_OR_DATE = re.compile(r"(?:№|\b[0-9]+[.)]?)\s*$")

# PDFium calls must be serialized, including the closing of its handles.
PDFIUM_LOCK = Lock()


class SpellingRequest(BaseModel):
    document_ids: list[str] = Field(min_length=1)


class SpellingFinding(BaseModel):
    original: str
    suggestion: str
    quote: str
    page: int
    pdf_url: str
    source_quote: str | None = Field(default=None, exclude=True)
    source_line: int | None = Field(default=None, exclude=True)
    ocr_fragment_id: str | None = Field(default=None, exclude=True)


class SkippedPage(BaseModel):
    page: int
    state: PAGE_STATE


class FileSpelling(BaseModel):
    document_id: str
    filename: str
    pdf_url: str
    total_pages: int | None = None
    checked_pages: int = 0
    skipped_pages: list[SkippedPage] = Field(default_factory=list)
    findings: list[SpellingFinding] = Field(default_factory=list)
    partial_pages: list[int] = Field(default_factory=list, exclude=True)
    ocr_pages: list[int] = Field(default_factory=list, exclude=True)
    error: str | None = None


class SpellingReport(BaseModel):
    state: Literal["checked", "partial", "unavailable"]
    documents: list[FileSpelling]
    error: str | None = None


@lru_cache(maxsize=1)
def russian_dictionary():
    from pymorphy3 import MorphAnalyzer
    from spellchecker import SpellChecker

    return SpellChecker(language="ru", distance=1), MorphAnalyzer(lang="ru")


def spelling_candidates(line: str):
    for word in RUSSIAN_WORD.finditer(line):
        prefix = line[:word.start()]
        if IDENTIFIER_OR_DATE.search(prefix):
            continue
        yield word


def page_findings(lines, number, pdf_url, suggest, *, fragment_ids=()):
    checked = False
    findings = {}
    for line_number, line in enumerate(lines, 1):
        for word in spelling_candidates(line):
            checked = True
            original = word[0]
            if original in findings or not (suggestion := suggest(original)):
                continue
            left = max(0, word.start() - 48)
            right = min(len(line), word.end() + 48)
            source_quote = line[left:right].strip()
            quote = ("…" if left else "") + source_quote + ("…" if right < len(line) else "")
            findings[original] = SpellingFinding(
                original=original, suggestion=suggestion, quote=quote, page=number, pdf_url=f"{pdf_url}#page={number}",
                source_quote=source_quote, source_line=line_number,
                ocr_fragment_id=fragment_ids[line_number - 1] if fragment_ids else None,
            )
    return checked, list(findings.values())


def intersection_area(first, second):
    left, bottom, right, top = first
    other_left, other_bottom, other_right, other_top = second
    return max(0, min(right, other_right) - max(left, other_left)) * max(0, min(top, other_top) - max(bottom, other_bottom))


def image_bounds(image):
    points = image.get_quad_points()
    container = image.container
    while container is not None:
        matrix = container.get_matrix()
        points = [matrix.on_point(*point) for point in points]
        container = container.container
    xs, ys = zip(*points)
    return min(xs), min(ys), max(xs), max(ys)


def native_lines(page, raw):
    bounds = page.get_bbox()
    images = [image_bounds(image) for image in page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE])]
    # A scan can use a painted OCR overlay. A large raster makes its provenance uncertain.
    scan = sum(intersection_area(image, bounds) for image in images) > intersection_area(bounds, bounds) / 2
    lines = []
    hidden_text = False
    unreliable_text = False
    with closing(page.get_textpage()) as text:
        line = []
        colors = [c_uint() for _ in range(4)]
        for index in range(text.count_chars()):
            codepoint = raw.FPDFText_GetUnicode(text, index)
            character = chr(codepoint) if 0 < codepoint <= 0x10FFFF else "\ufffd"
            if character in "\r\n":
                lines.append("".join(line))
                line.clear()
                continue
            if character.isspace():
                line.append(" ")
                continue
            obj = raw.FPDFText_GetTextObject(text, index)
            mode = raw.FPDFTextObj_GetTextRenderMode(obj) if obj else raw.FPDF_TEXTRENDERMODE_UNKNOWN
            has_color = raw.FPDFText_GetFillColor(text, index, *colors)
            char_bounds = text.get_charbox(index) if obj else None
            if mode in (raw.FPDF_TEXTRENDERMODE_INVISIBLE, raw.FPDF_TEXTRENDERMODE_CLIP) or (has_color and not colors[3].value):
                hidden_text = True
            elif scan or (char_bounds and any(intersection_area(char_bounds, image) > 0 for image in images)):
                # Embedded text over a raster may be recognition output, even when painted.
                unreliable_text = True
            elif (
                mode in (raw.FPDF_TEXTRENDERMODE_FILL, raw.FPDF_TEXTRENDERMODE_FILL_STROKE)
                and has_color and raw.FPDFText_HasUnicodeMapError(text, index) == 0
                and character.isprintable() and character != "\ufffd"
                and char_bounds and intersection_area(char_bounds, bounds) > 0
            ):
                line.append(character)
                continue
            else:
                unreliable_text = True
            line.append("\ufffd")
        lines.append("".join(line))
    # Discard fragments around a glyph whose source cannot be established.
    clean = []
    continuation = False
    for line in lines:
        normalized = " ".join(line.split())
        if not normalized:
            continue
        if not continuation and "\ufffd" not in normalized:
            clean.append(normalized)
        continuation = normalized.endswith(("-", "‐", "‑", "\u00ad"))
    return clean, hidden_text, scan, unreliable_text


def check_file(document, pdfium, suggest, *, include_ocr):
    card = document.card()
    filename = document.path.name
    if card.id.startswith("upload-"):
        filename = filename.removeprefix(card.id.removeprefix("upload-") + "_")
    result = FileSpelling(document_id=card.id, filename=filename, pdf_url=card.pdf_url)
    indexed = set(card.indexed_pages)
    pages = document.ocr.pages if include_ocr and document.ocr else ()
    page_counts = Counter(page.number for page in pages)
    ocr = {page.number: [fragment for fragment in page.fragments if fragment.fragment_id.strip()]
           for page in pages if page_counts[page.number] == 1}
    pdf_errors = (OSError, ValueError, pdfium.PdfiumError)
    try:
        before = document.path.stat()
        with closing(pdfium.PdfDocument(document.path)) as pdf:
            result.total_pages = len(pdf)
            for index in range(len(pdf)):
                number = index + 1
                checked_ocr = False
                try:
                    with closing(pdf[index]) as page:
                        lines, hidden, scan, unreliable = native_lines(page, pdfium.raw)
                    checked, findings = page_findings(lines, number, card.pdf_url, suggest)
                    if not checked and (fragments := ocr.get(number)):
                        checked_ocr, findings = page_findings(
                            (fragment.text for fragment in fragments), number, card.pdf_url, suggest,
                            fragment_ids=[fragment.fragment_id for fragment in fragments],
                        )
                        if checked_ocr:
                            result.ocr_pages.append(number)
                except pdf_errors:
                    result.skipped_pages.append(SkippedPage(page=number, state="unreadable"))
                    continue
                if checked or checked_ocr:
                    result.checked_pages += 1
                    if hidden or unreliable or checked_ocr:
                        result.partial_pages.append(number)
                    result.findings.extend(findings)
                else:
                    if hidden or (not lines and number in indexed):
                        state = "ocr_only"
                    elif scan:
                        state = "scan"
                    else:
                        state = "unreadable" if unreliable else "no_text"
                    result.skipped_pages.append(SkippedPage(page=number, state=state))
        after = document.path.stat()
    except pdf_errors:
        return FileSpelling(
            document_id=card.id, filename=filename, pdf_url=card.pdf_url,
            error="Не удалось открыть или прочитать PDF.",
        )
    if (before.st_mtime_ns, before.st_size) != (after.st_mtime_ns, after.st_size):
        return FileSpelling(
            document_id=card.id, filename=filename, pdf_url=card.pdf_url,
            error="PDF изменился во время проверки. Запустите проверку повторно.",
        )
    return result


def check_package_spelling(documents: list[Document], *, include_ocr=False) -> SpellingReport:
    try:
        import pypdfium2 as pdfium

        dictionary, morphology = russian_dictionary()
    except (ImportError, OSError, ValueError):
        return SpellingReport(
            state="unavailable", documents=[],
            error="Локальный словарь или модуль чтения PDF недоступен. Проверьте установку зависимостей.",
        )

    @lru_cache(maxsize=4096)
    def suggest(word):
        if word in dictionary or morphology.word_is_known(word):
            return None
        candidate = None
        for variant in dictionary.edit_distance_1(word):
            if not morphology.word_is_known(variant):
                continue
            if candidate is not None:
                return None
            candidate = variant
        return candidate

    with PDFIUM_LOCK:
        files = [check_file(document, pdfium, suggest, include_ocr=include_ocr) for document in documents]
    if not any(file.checked_pages for file in files):
        return SpellingReport(state="unavailable", documents=files)
    partial = any(file.error or file.skipped_pages for file in files)
    return SpellingReport(state="partial" if partial else "checked", documents=files)
