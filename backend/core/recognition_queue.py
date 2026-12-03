import asyncio
import logging
from collections.abc import Callable
from dataclasses import dataclass
from threading import Event
from typing import Optional

from pydantic import BaseModel

from .library import Document, generated_ocr_path, library_path
from .local_io import write_atomic
from .ocr import RecognitionInterrupted, check_interrupted, pdf_page_count, recognize_pdf


logger = logging.getLogger(__name__)


class RecognitionSettings(BaseModel):
    automatic: bool


class RecognitionStatus(RecognitionSettings):
    active_id: Optional[str]
    active_manual: bool
    queued_ids: list[str]
    errors: dict[str, str]
    revision: int


@dataclass
class RecognitionJob:
    document: Document
    manual: bool
    cancel: Event


def recognize_document(job: RecognitionJob) -> str:
    page_count = pdf_page_count(job.document.path, job.cancel)
    result = None
    for start in range(1, page_count + 1, 8):
        batch = recognize_pdf(job.document.path, list(range(start, min(start + 8, page_count + 1))), job.cancel)
        if result is None:
            result = batch
        elif result.sha256 == batch.sha256:
            result.pages.extend(batch.pages)
        else:
            raise RuntimeError("PDF изменился во время распознавания.")
    check_interrupted(job.cancel)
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
                self.revision += 1
            except RecognitionInterrupted:
                pass
            except (OSError, ValueError, RuntimeError) as error:
                if not job.cancel.is_set():
                    self.errors[document_id] = str(error)
                    logger.warning("OCR failed for %s: %s", document_id, error)
            finally:
                self.active = None
