import re
import shutil
import unicodedata
from base64 import b64encode
from functools import lru_cache
from pathlib import Path
from tempfile import TemporaryDirectory
from typing import Literal

from PIL import Image
from pydantic import BaseModel, Field

from ..checks.completeness import ACT, ReviewPacket, locate_marks
from .appendix_draft import heading_at_page_start
from .docling_layout import heading_from_docling, pdf_digest
from .library import Document, library_path
from .ocr import Fragment, RecognizedPage, pdf_page_count, recognize_images, run_tool


class PdfReviewRequest(BaseModel):
    page: int = Field(ge=1)
    quote: str = Field(max_length=8000)
    rotation: Literal[0, 90, 180, 270, -2, 2] = 0
    retry: bool = False


class ParentSection(BaseModel):
    page: int
    quote: str


class PdfReviewPage(BaseModel):
    png: str
    total_pages: int
    bounds: list[list[float]]
    state: Literal["located", "located_anchor", "ambiguous", "unmatched", "no_text", "ocr_unavailable"]
    heading: str | None = None
    heading_scope: Literal["act", "order"] | None = None
    heading_source: Literal["packet", "ocr", "docling"] | None = None
    parent: ParentSection | None = None
    recovered_text: str | None = None


def normalized(text: str) -> str:
    return " ".join(unicodedata.normalize("NFC", text).casefold().replace("\u00ad", "").split())


def locate_quote(page: RecognizedPage, quote: str) -> tuple[str, list[list[float]]]:
    needle = normalized(quote)
    if not needle or len(needle) < 6:
        return "unmatched", []
    stream = ""
    spans = []
    for index, line in enumerate(page.lines):
        if not (line := normalized(line)):
            continue
        start = len(stream) + int(bool(stream))
        stream += (" " if stream else "") + line
        spans.append((index, start, len(stream)))
    pattern = re.compile(r"(?<!\w)" + re.escape(needle) + r"(?!\w)")
    match = pattern.search(stream)
    if not match:
        return "unmatched", []
    if pattern.search(stream, match.start() + 1):
        return "ambiguous", []
    if len(page.bounds) != len(page.lines):
        return "unmatched", []
    start, end = match.span()
    bounds = [page.bounds[index] for index, left, right in spans if left < end and start < right]
    if not bounds or not all(len(box) == 4 and 0 <= box[0] < box[2] <= 1
                             and 0 <= box[1] < box[3] <= 1 for box in bounds):
        return "unmatched", []
    return "located", bounds


def appendix_heading(page: RecognizedPage) -> tuple[str | None, str | None]:
    # A header block can start after a printed page number or other short running header.
    # Keep it as a candidate and require a parent citation before naming its scope.
    fragments = [Fragment(fragment_id=str(index), line=index, text=text)
                 for index, text in enumerate(page.lines, 1)]
    for index, box in enumerate(page.bounds[:8]):
        if len(box) != 4 or box[1] > 0.30:
            continue
        if not (heading := heading_at_page_start(fragments[index:])) or not heading.scope:
            continue
        if not normalized(heading.fragments[0].text).startswith("приложение"):
            continue
        return " ".join(part.text for part in heading.fragments), heading.scope
    return None, None


def apply_review_packet(
    document: Document, request: PdfReviewRequest, reading: RecognizedPage | None, preview: PdfReviewPage,
) -> None:
    if not document.ocr or not document.entry.appendix_check:
        return
    try:
        path = library_path().parent / document.entry.appendix_check
        packet = ReviewPacket.model_validate_json(path.read_text(encoding="utf-8-sig"))
        if packet.sha256 != document.ocr.sha256:
            return
        located = locate_marks(document, packet)
    except (OSError, ValueError):
        return
    on_page = [item for item in located.values() if item.page == request.page]
    if reading and request.quote and preview.state == "unmatched":
        marked = [item for item in on_page if normalized(item.text) == normalized(request.quote)]
        if len(marked) == 1:
            fragments = next(page.fragments for page in document.ocr.pages if page.number == request.page)
            item = marked[0]
            start = item.offset
            anchor = " ".join(fragment.text for fragment in fragments[start:start + min(3, len(item.mark.fragment_ids))])
            if len(normalized(anchor)) >= 30:
                state, bounds = locate_quote(reading, anchor)
                if state == "located":
                    preview.bounds = bounds
                    preview.state = "located_anchor"
    headings = {mark.fragment_ids[0] for mark in packet.headings}
    matches = [item for item in on_page if item.id in headings]
    if len(matches) != 1:
        return
    heading = matches[0]
    parent = located.get(heading.mark.parent_id) if heading.mark.parent_id in headings else None
    if parent and (parent.position >= heading.position or parent.mark.parent_id != ACT):
        parent = None
    preview.heading = heading.text
    preview.heading_source = "packet"
    preview.heading_scope = "act" if heading.mark.parent_id == ACT else "order" if parent else None
    if parent:
        preview.parent = ParentSection(page=parent.page, quote=parent.text[:8000])


@lru_cache(maxsize=12)
def page_count(path: Path, version: str) -> int:
    return pdf_page_count(path)


def read_page_image(path: Path, page: int, rotation: int) -> tuple[bytes, RecognizedPage | None]:
    poppler = shutil.which("pdftoppm")
    if not poppler:
        raise RuntimeError("Для просмотра страницы требуется pdftoppm.")
    with TemporaryDirectory(prefix="kantkod-source-") as directory:
        prefix = Path(directory) / f"page-{page:08d}"
        image_path = prefix.with_suffix(".png")
        run_tool([poppler, "-f", str(page), "-l", str(page), "-scale-to", "2400",
                  "-cropbox", "-png", "-singlefile", str(path), str(prefix)], "Просмотр PDF")
        if not image_path.is_file():
            raise IndexError("Страница отсутствует в PDF.")
        if rotation:
            with Image.open(image_path) as image:
                corrected = image.rotate(-rotation, resample=Image.Resampling.BICUBIC,
                                         expand=rotation % 90 == 0, fillcolor="white")
                corrected.save(image_path)
        try:
            reading = recognize_images(directory, [page], None, geometry=True)[0]
        except (OSError, ValueError, RuntimeError):
            reading = None
        return image_path.read_bytes(), reading


@lru_cache(maxsize=12)
def page_image(path: Path, version: str, page: int) -> tuple[bytes, RecognizedPage | None]:
    return read_page_image(path, page, rotation=0)


def review_page(document: Document, version: str, request: PdfReviewRequest) -> PdfReviewPage:
    path = document.path
    total_pages = page_count(path, version)
    if request.page > total_pages:
        raise IndexError("Страница отсутствует в PDF.")
    if request.retry or request.rotation:
        data, page = read_page_image(path, request.page, request.rotation)
    else:
        data, page = page_image(path, version, request.page)
    png = b64encode(data).decode("ascii")
    if page is None:
        preview = PdfReviewPage(png=png, total_pages=total_pages, bounds=[], state="ocr_unavailable")
    elif not any(line.strip() for line in page.lines):
        preview = PdfReviewPage(png=png, total_pages=total_pages, bounds=[], state="no_text")
    else:
        state, bounds = locate_quote(page, request.quote)
        heading, scope = appendix_heading(page)
        preview = PdfReviewPage(
            png=png, total_pages=total_pages, bounds=bounds, state=state, heading=heading, heading_scope=scope,
            heading_source="ocr" if heading else None,
            recovered_text="\n".join(page.lines)[:12000] if request.retry else None,
        )
    apply_review_packet(document, request, page, preview)
    if not preview.heading and (library_path().parent / "docling").is_dir():
        digest = document.ocr.sha256 if document.ocr else pdf_digest(path)
        if docling_heading := heading_from_docling(digest, request.page):
            preview.heading = docling_heading
            preview.heading_source = "docling"
    return preview
