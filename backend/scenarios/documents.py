from contextlib import closing
from dataclasses import dataclass, field, replace
from hashlib import sha256
from pathlib import Path
from threading import Event

import pypdfium2 as pdfium

from ..checks.package_spelling import PDFIUM_LOCK, native_lines
from ..core.analysis_history import review_version
from ..core.document_search import Excerpt
from ..core.library import Document, generated_ocr_path, library_path, scenario_uploads_path
from ..core.ocr import check_interrupted
from .models import Attachment, DocumentCoverage, Format, ImageLocation, Location, PdfLocation, SkippedPage, Source, TextLocation
from .office import MAX_FILE_BYTES, OfficeError, read_office
from .plain_files import IMAGE_TYPES, MAX_PASSAGES, TEXT_TYPES, ImageReading, TextFileError, image_reading_path, read_image_result, read_text_file

MAX_PDF_PAGES = 2_000
MAX_PDF_TEXT = 5_000_000
MAX_PDF_FRAGMENTS = 60_000
ATTACHMENT_FORMATS = {"docx", "xlsx", *TEXT_TYPES, *IMAGE_TYPES}


@dataclass(frozen=True)
class Selected:
    card: Attachment
    path: Path
    pdf: Document | None
    stamps: tuple[tuple[Path, tuple[int, ...] | None], ...]
    image_reading: ImageReading | None = None

    def unchanged(self):
        return all(stamp(path) == old for path, old in self.stamps)


@dataclass
class Text:
    document: Selected
    sources: list[Source] = field(default_factory=list)
    total_pages: int | None = None
    skipped_pages: list[SkippedPage] = field(default_factory=list)
    reason: str = ""

    def coverage(self, hits: int | None = None) -> DocumentCoverage:
        pages = {source.location.page for source in self.sources if source.location.kind == "pdf"}
        return DocumentCoverage(
            document_id=self.document.card.id, format=self.document.card.format,
            state=("skipped" if not self.sources else "partial" if self.skipped_pages or self.reason else "processed"),
            reason=self.reason or ("" if self.sources else "В документе нет доступного текста."),
            total_pages=self.total_pages, text_pages=len(pages) if self.total_pages is not None else None,
            elements_seen=len(self.sources), elements_selected=hits, skipped_pages=self.skipped_pages,
        )


def stamp(path):
    try:
        stats = path.stat()
        return stats.st_dev, stats.st_ino, stats.st_size, stats.st_ctime_ns, stats.st_mtime_ns
    except OSError:
        return None


def attachment_directory() -> Path:
    return scenario_uploads_path() / "office"


def attachment_paths(ids):
    directory = attachment_directory()
    remaining = set(ids)
    if not remaining or not directory.is_dir():
        return {}
    found = {}
    for path in directory.iterdir():
        upload_id, separator, title = path.stem.partition("_")
        document_id = f"upload-{upload_id}"
        if (separator and title and document_id in remaining
                and path.suffix[1:] in ATTACHMENT_FORMATS and path.is_file()):
            found[document_id] = path
            remaining.remove(document_id)
            if not remaining:
                break
    return found


def select(document_id, pdf: Document | None, path: Path) -> Selected:
    format: Format = path.suffix.lower()[1:]
    title = pdf.entry.title if pdf else path.stem.partition("_")[2]
    base = f"/api/v1/scenarios/documents/{document_id}/original"
    paths = [path]
    if pdf:
        paths.append(generated_ocr_path(document_id))
        paths.extend(library_path().parent / item for item in (pdf.entry.ocr, pdf.entry.appendix_check) if item)
    if format in IMAGE_TYPES:
        paths.append(image_reading_path(document_id))
    stamps = tuple((item, stamp(item)) for item in paths)
    version = None
    reason = None
    try:
        if pdf:
            original, evidence = review_version(pdf)
            if pdf.ocr and original != pdf.ocr.sha256:
                pdf = replace(pdf, ocr=None)
                original, evidence = review_version(pdf)
            version = sha256(f"{original}:{evidence}".encode()).hexdigest()
        else:
            if path.stat().st_size > MAX_FILE_BYTES:
                raise OfficeError("Размер файла превышает 20 МБ.")
            with path.open("rb") as stream:
                digest = sha256()
                for block in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(block)
                version = digest.hexdigest()
        if any(stamp(item) != old for item, old in stamps):
            raise OSError()
    except OfficeError as error:
        reason = str(error)
    except OSError:
        version = None
        reason = "Оригинал недоступен или изменился во время чтения."
    reading = read_image_result(document_id, version) if version and format in IMAGE_TYPES else None
    card = Attachment(
        id=document_id, title=title, format=format, version=version,
        original_url=f"{base}?version={version}" if version else base,
        mention="@{" + document_id + "}", reason=reason,
        image_ocr=reading.status if reading else None,
    )
    return Selected(card, path, pdf, stamps, reading)


def make_source(document: Selected, location: Location, quote: str, origin, cell_value=None):
    card = document.card
    fingerprint = f"{card.id}\0{card.version}\0{location.model_dump_json()}\0{quote}"
    page = location.page if location.kind == "pdf" else None
    return Source(
        id=sha256(fingerprint.encode()).hexdigest(), document_id=card.id, version=card.version,
        title=card.title, format=card.format, quote=quote, location=location,
        original_url=card.original_url + (f"#page={page}" if page is not None else ""), origin=origin,
        pdf_url=f"/api/v1/library/{card.id}/pdf#page={page}" if page is not None else None, cell_value=cell_value,
    )


def excerpt_source(document: Selected, excerpt: Excerpt):
    return make_source(document, PdfLocation(page=excerpt.page, fragment_ids=list(excerpt.source_ids) or [excerpt.fragment_id]), excerpt.quote, "ocr")


def read_pdf(text: Text, cancel: Event):
    document = text.document
    ocr_pages = {}
    duplicates = set()
    for page in document.pdf.ocr.pages if document.pdf.ocr else ():
        if page.number in ocr_pages:
            duplicates.add(page.number)
        ocr_pages[page.number] = page.fragments
    char_count = 0
    with PDFIUM_LOCK, closing(pdfium.PdfDocument(document.path)) as pdf:
        text.total_pages = len(pdf)
        if len(pdf) > MAX_PDF_PAGES:
            text.reason = f"Доступно для извлечения до {MAX_PDF_PAGES} страниц. Остальные страницы вне лимита."
        for number in range(1, min(len(pdf), MAX_PDF_PAGES) + 1):
            check_interrupted(cancel)
            origin = "ocr"
            seen = set()
            fragments = []
            for item in ocr_pages.get(number, ()) if number not in duplicates else ():
                if item.text.strip():
                    ident = item.fragment_id if item.fragment_id not in seen else f"ocr-{number}-{item.line}-{len(fragments)}"
                    fragments.append((ident, item.text))
                    seen.add(ident)
            try:
                # Prefer a complete readable text layer. Stored OCR is the fallback for raster or uncertain pages.
                with closing(pdf[number - 1]) as page:
                    with closing(page.get_textpage()) as page_text:
                        if page_text.count_chars() > MAX_PDF_TEXT:
                            raise ValueError("Page text limit")
                        raw = page_text.get_text_bounded()
                    if raw.strip():
                        _, hidden, scan, unreliable = native_lines(page, pdfium.raw)
                        reliable = not (hidden or scan or unreliable)
                        if reliable or not fragments:
                            origin = "native_text" if reliable else "ocr"
                            fragments = [(f"layer-{number}-{index}", line)
                                         for index, line in enumerate(raw.splitlines(), 1) if line.strip()]
            except (OSError, ValueError, pdfium.PdfiumError):
                if not fragments:
                    text.skipped_pages.append(SkippedPage(page=number, reason="Не удалось прочитать текст страницы."))
                    continue
            if not fragments:
                text.skipped_pages.append(SkippedPage(page=number, reason="Нет доступного текста. Требуется OCR."))
                continue
            page_size = sum(len(fragment) for _, fragment in fragments)
            if char_count + page_size > MAX_PDF_TEXT or len(text.sources) + len(fragments) > MAX_PDF_FRAGMENTS:
                text.skipped_pages.append(SkippedPage(page=number, reason="Превышен лимит извлечённого текста PDF."))
                continue
            char_count += page_size
            text.sources.extend(
                make_source(document, PdfLocation(page=number, fragment_ids=[ident]), quote, origin)
                for ident, quote in fragments
            )


def read_lines(text: Text, lines: list[str], cancel: Event, engine=None) -> None:
    for number, line in enumerate(lines, start=1):
        check_interrupted(cancel)
        for offset in range(0, len(line), 1000):
            part = line[offset:offset + 1000]
            if not part.strip():
                continue
            if len(text.sources) >= MAX_PASSAGES:
                text.reason = "Превышен лимит фрагментов. Доступна только часть текста."
                return
            location = (ImageLocation(line=number, column=offset + 1, engine=engine)
                        if engine else TextLocation(line=number, column=offset + 1))
            text.sources.append(make_source(text.document, location, part, "ocr" if engine else "native_text"))


def extract(document: Selected, cancel: Event) -> Text:
    text = Text(document)
    if not document.card.version:
        text.reason = document.card.reason or "Версия документа недоступна."
        return text
    try:
        if document.pdf:
            read_pdf(text, cancel)
        elif document.card.format in TEXT_TYPES:
            read_lines(text, read_text_file(document.path).splitlines(), cancel)
        elif document.card.format in IMAGE_TYPES:
            reading = document.image_reading
            if reading:
                text.reason = reading.status.reason
                read_lines(text, reading.lines, cancel, reading.status.engine)
            else:
                text.reason = "Для этой версии изображения нет результата OCR."
        else:
            text.sources.extend(make_source(document, part.location, part.quote, "structured", part.cell_value)
                                for part in read_office(document.path, document.card.format))
    except (OfficeError, TextFileError) as error:
        text.reason = str(error)
    except (OSError, ValueError, pdfium.PdfiumError):
        text.reason = "Не удалось открыть оригинал или прочитать текст."
    if not document.unchanged():
        text.sources.clear()
        text.reason = "Документ изменился при извлечении текста. Обновите список прикреплений."
    return text
