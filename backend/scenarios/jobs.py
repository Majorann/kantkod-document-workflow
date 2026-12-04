import logging
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from threading import Event, Lock
from time import monotonic
from uuid import uuid4

from . import orchestrator
from .models import Issue, Progress, Result, Run
from .rendering import markdown

MAX_ACTIVE = 8
MAX_HISTORY = 32
RETENTION_SECONDS = 3600
ACTIVE = {"queued", "running", "cancelling"}
LOGGER = logging.getLogger(__name__)


@dataclass
class Job:
    run: Run
    cancel: Event = field(default_factory=Event)
    finished_at: float | None = None


class Jobs:
    def __init__(self):
        self.lock = Lock()
        self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix="scenario")
        self.items: dict[str, Job] = {}

    def prune(self):
        expired = monotonic() - RETENTION_SECONDS
        finished = [key for key, job in self.items.items() if job.finished_at is not None]
        oldest = sorted(finished, key=lambda key: self.items[key].finished_at)
        for index, key in enumerate(oldest):
            if self.items[key].finished_at < expired or len(oldest) - index > MAX_HISTORY:
                del self.items[key]

    def submit(self, context, documents):
        with self.lock:
            self.prune()
            if sum(job.run.state in ACTIVE for job in self.items.values()) >= MAX_ACTIVE:
                raise OverflowError()
            run = Run(id=uuid4().hex, state="queued", progress=Progress())
            job = Job(run=run)
            self.items[run.id] = job
            self.executor.submit(self.execute, job, context, documents)
            return run.model_copy(deep=True)

    def execute(self, job, context, documents):
        def publish(progress, result):
            with self.lock:
                job.run.progress = progress
                job.run.result = result.model_copy(deep=True)

        with self.lock:
            if not job.cancel.is_set():
                job.run.state = "running"
        try:
            result = orchestrator.run(context, documents, job.cancel, publish)
            with self.lock:
                job.run.result = result
                job.run.state = "cancelled" if job.cancel.is_set() else "completed"
                job.run.progress = Progress(phase="done", completed=len(result.operations), total=len(context.operations))
                job.finished_at = monotonic()
                self.prune()
        except Exception as error:
            LOGGER.error("Сбой сценария обработки (%s).", type(error).__name__)
            with self.lock:
                result = job.run.result or Result(
                    scenario_id=context.scenario_id, document_ids=[doc.card.id for doc in documents],
                    summary="Операция прервана.",
                )
                result.errors.append(Issue(code="internal_failure", message="Внутренняя ошибка выполнения сценария."))
                job.run.result = result
                job.run.state = "failed"
                job.run.progress = job.run.progress.model_copy(update={"phase": "done"})
                job.finished_at = monotonic()
                self.prune()

    def get(self, run_id, cancel=False):
        with self.lock:
            self.prune()
            job = self.items.get(run_id)
            if job is None:
                return None
            if cancel and job.run.state in ACTIVE:
                job.cancel.set()
                job.run.state = "cancelling"
            snapshot = job.run.model_copy(deep=True)
        if snapshot.result:
            snapshot.result.markdown = markdown(snapshot.result)
        return snapshot
