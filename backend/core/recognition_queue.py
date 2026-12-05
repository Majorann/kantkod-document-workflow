import asyncio
import logging
from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
from threading import Event
from typing import Optional

from pydantic import BaseModel

from .library import Document, generated_ocr_path, library_path
from .local_io import write_atomic
from .ocr import (
    DocumentOcr, RecognitionInterrupted, check_interrupted, page_from_lines, pdf_digest, recognize_pdf,
)


logger = logging.getLogger(__name__)


class RecognitionSettings(BaseModel):
    automatic: bool


class RecognitionProgress(BaseModel):
    completed: int
    total: int


class RecognitionStatus(RecognitionSettings):
    active_id: Optional[str]
    active_manual: bool
    queued_ids: list[str]
    errors: dict[str, str]
    revision: int
    progress: Optional[RecognitionProgress] = None


@dataclass
class RecognitionJob:
    document: Document
    manual: bool
    cancel: Event
    progress: Optional[RecognitionProgress] = None


def checkpoint_path(document: Document):
    return generated_ocr_path(document.entry.id).with_suffix(".partial.json")


def recognize_document(job: RecognitionJob) -> str:
    import pypdfium2 as pdfium

    from ..checks.package_spelling import PDFIUM_LOCK, native_lines

    path = job.document.path
    digest = pdf_digest(path, job.cancel)
    with PDFIUM_LOCK, closing(pdfium.PdfDocument(path)) as pdf:
        page_count = len(pdf)
    checkpoint = checkpoint_path(job.document)
    result = DocumentOcr(source=path.name, sha256=digest, engine="hybrid-pdf-windows", pages=[])
    try:
        saved = DocumentOcr.model_validate_json(checkpoint.read_bytes())
        if (saved.sha256 == digest and saved.engine == result.engine
                and len(saved.pages) <= page_count and all(
                    page.number == index for index, page in enumerate(saved.pages, 1))):
            result.pages = saved.pages
    except (OSError, ValueError):
        pass
    job.progress = RecognitionProgress(completed=len(result.pages), total=page_count)
    for start in range(len(result.pages) + 1, page_count + 1, 8):
        numbers = range(start, min(start + 8, page_count + 1))
        pages = {}
        with PDFIUM_LOCK, closing(pdfium.PdfDocument(path)) as pdf:
            for number in numbers:
                check_interrupted(job.cancel)
                try:
                    with closing(pdf[number - 1]) as page:
                        _, hidden, scan, unreliable = native_lines(page, pdfium.raw)
                        if hidden or scan or unreliable:
                            continue
                        with closing(page.get_textpage()) as text:
                            raw = text.get_text_bounded()
                    if raw.strip():
                        pages[number] = page_from_lines(digest, number, raw.splitlines())
                except (OSError, ValueError, pdfium.PdfiumError):
                    continue
        scans = [number for number in numbers if number not in pages]
        if scans:
            batch = recognize_pdf(path, scans, job.cancel, digest=digest)
            pages.update((page.number, page) for page in batch.pages)
        result.pages.extend(pages[number] for number in numbers)
        write_atomic(checkpoint, result.model_dump_json() + "\n")
        job.progress = RecognitionProgress(completed=len(result.pages), total=page_count)
    check_interrupted(job.cancel)
    if pdf_digest(path, job.cancel) != digest:
        raise RuntimeError("PDF изменился во время распознавания.")
    return result.model_dump_json(indent=2) + "\n"


class RecognitionQueue:
    def __init__(self, library: Callable[[], dict[str, Document]]) -> None:
        self.library = library
        self.automatic = False
        self.active: Optional[RecognitionJob] = None
        self.manual: dict[str, Document] = {}
        self.errors: dict[str, str] = {}
        self.revision = 0
        self.worker: Optional[asyncio.Task] = None

    def status(self) -> RecognitionStatus:
        return RecognitionStatus(
            automatic=self.automatic,
            active_id=self.active.document.entry.id if self.active else None,
            active_manual=bool(self.active and self.active.manual),
            queued_ids=list(self.manual),
            errors=self.errors,
            revision=self.revision,
            progress=self.active.progress if self.active else None,
        )

    def settings_path(self):
        return library_path().parent / "ocr-settings.json"

    def start(self) -> None:
        path = self.settings_path()
        try:
            self.automatic = RecognitionSettings.model_validate_json(path.read_bytes()).automatic
        except FileNotFoundError:
            pass
        except (OSError, ValueError):
            logger.exception("Could not read the OCR settings")
        self.wake()

    def configure(self, automatic: bool) -> None:
        write_atomic(self.settings_path(), RecognitionSettings(automatic=automatic).model_dump_json() + "\n")
        self.automatic = automatic
        if not automatic:
            self.interrupt_background()
        self.wake()

    def submit(self, document: Document) -> None:
        document_id = document.entry.id
        if self.active and self.active.manual and self.active.document.entry.id == document_id:
            return
        self.errors.pop(document_id, None)
        self.manual[document_id] = document
        self.interrupt_background()
        self.wake()

    def interrupt_background(self) -> None:
        if self.active and not self.active.manual:
            self.active.cancel.set()

    def wake(self) -> None:
        if (self.automatic or self.manual) and (self.worker is None or self.worker.done()):
            self.worker = asyncio.create_task(self.run())

    async def close(self) -> None:
        self.automatic = False
        self.manual.clear()
        if self.active:
            self.active.cancel.set()
        if self.worker:
            await self.worker

    async def run(self) -> None:
        while self.manual or self.automatic:
            manual = bool(self.manual)
            if manual:
                document = self.manual.pop(next(iter(self.manual)))
            else:
                try:
                    documents = await asyncio.to_thread(self.library)
                except (OSError, ValueError):
                    logger.exception("Could not read the library for automatic OCR")
                    return
                if self.manual or not self.automatic:
                    continue
                document = next((item for item in documents.values()
                                 if item.ocr is None and item.entry.id not in self.errors), None)
                if document is None:
                    return
            job = RecognitionJob(document, manual, Event())
            self.active = job
            document_id = document.entry.id
            try:
                payload = await asyncio.to_thread(recognize_document, job)
                check_interrupted(job.cancel)
                write_atomic(generated_ocr_path(document_id), payload)
                checkpoint_path(document).unlink(missing_ok=True)
                self.revision += 1
            except RecognitionInterrupted:
                pass
            except (OSError, ValueError, RuntimeError) as error:
                if not job.cancel.is_set():
                    self.errors[document_id] = str(error)
                    logger.warning("OCR failed for %s: %s", document_id, error)
            finally:
                self.active = None
