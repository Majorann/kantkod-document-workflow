import asyncio
import logging
import re
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import TemporaryFile
from typing import Optional, Union
from uuid import uuid4

from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from . import deepseek
from .checks.completeness import analyze_completeness
from .checks.document_checklist import ChecklistReport, ChecklistRequest, build_document_checklist
from .checks.package_deadline import PackageCheck, PackageCheckRequest, compare_package_deadlines, package_readiness
from .checks.package_report import PackageReport, PackageReportRequest, build_package_report
from .checks.package_semantic import add_semantic_stage, model_auto_enabled
from .checks.package_spelling import SpellingReport, SpellingRequest, check_package_spelling
from .core.analysis_history import (
    ReviewVersion, current_results, has_document_result, result_by_id, review_version, save_result,
)
from .core.archive import (
    ArchiveSourceChanged, CaseArchiveOptions, CaseArchiveRequest, CaseChecks, CaseCopy, CHUNK_SIZE,
    build_archive, case_archive_options,
)
from .core.catalog_graph import router as graph_router, suggest_for_new_record
from .core.document_relationships import Relationship, find_relationships
from .core.document_chat import CaseChatRequest, ChatReply, ChatRequest, chat, chat_case
from .core.document_search import SearchRequest, SearchResult, search
from .core.filing import (
    CaseAssignment, CaseCreate, CaseDefinition, CaseInventory, CaseSettings, DuplicateCaseIndex,
    CaseSuggestion, assign, assigned_case, case_catalog, case_settings, create_case, inventory, suggest_case, update_case,
)
from .core.library import Document, DocumentCard, LibraryEntry, read_library, scenario_uploads_path, uploads_path
from .core.ocr import pdf_page_count
from .core.recognition_queue import RecognitionQueue, RecognitionSettings, RecognitionStatus
from .core.revisions import RevisionComparison, compare_revisions
from .core.uploads import MAX_PDF_BYTES, staged_upload
from .core.rubric_classification import AutoRubricRequest, RubricModelDisabled, RubricNeedsReview, classify_document
from .core.rubrics import (
    DuplicateRubric,
    RubricAssignment,
    RubricGroup,
    RubricTitle,
    create_rubric,
    list_groups,
    set_rubric,
)
from .core.templates import router as templates_router
from .scenarios.api import create_router
from .schemas import AnalysisRequest, AnalysisResult, AnalysisState, DocumentReview, ReviewSummary


@asynccontextmanager
async def lifespan(app: FastAPI):
    recognition.start()
    try:
        yield
    finally:
        await recognition.close()


app = FastAPI(title="КАНТКОД · Внутренний документооборот", lifespan=lifespan)
app.include_router(templates_router)
app.include_router(graph_router)
fixture_path = Path(__file__).resolve().parents[1] / "local" / "result.mock.json"
mock_results: dict[str, AnalysisResult] = {}
if fixture_path.is_file():
    mock_result = AnalysisResult.model_validate_json(fixture_path.read_text(encoding="utf-8"))
    mock_results[mock_result.dataset_id] = mock_result.model_copy(update={"mock": True})
analyses: dict[str, AnalysisState] = {}
failed_analyses: set[str] = set()
logger = logging.getLogger(__name__)


def saved_result(analysis_id: str) -> AnalysisResult:
    if analysis_id in failed_analyses:
        raise HTTPException(status_code=503, detail="Не удалось завершить и сохранить проверку. Повторите запуск.")
    try:
        result = result_by_id(analysis_id)
    except (OSError, sqlite3.Error, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось прочитать историю проверок.") from None
    if result is None:
        raise HTTPException(status_code=404, detail="Запуск не найден.")
    return result


async def finish_analysis(
    analysis: AnalysisState, source: Union[Document, AnalysisResult], allow_model: bool, version: ReviewVersion | None,
) -> None:
    try:
        if isinstance(source, AnalysisResult):
            await asyncio.sleep(0.5)
            result = source.model_copy(update={"analysis_id": analysis.analysis_id})
        else:
            checks, mock = await run_in_threadpool(analyze_completeness, source, allow_model=allow_model)
            if await run_in_threadpool(review_version, source) != version:
                raise ValueError("Источники изменились во время проверки.")
            result = AnalysisResult(
                analysis_id=analysis.analysis_id,
                dataset_id=analysis.dataset_id,
                mock=mock,
                checks=checks,
            )
        await run_in_threadpool(save_result, result, version)
    except (OSError, sqlite3.Error, ValueError):
        logger.exception("Could not save analysis %s", analysis.analysis_id)
        failed_analyses.add(analysis.analysis_id)
    finally:
        analyses.pop(analysis.analysis_id, None)


@app.post("/api/v1/analyses", status_code=202, responses={404: {}})
async def start_analysis(
    request: AnalysisRequest, background_tasks: BackgroundTasks, allow_model: bool = False,
) -> AnalysisState:
    source: Optional[Union[Document, AnalysisResult]] = mock_results.get(request.dataset_id)
    if source is None:
        library = await run_in_threadpool(library_or_error)
        source = library.get(request.dataset_id)
    if source is None:
        raise HTTPException(status_code=404, detail="Комплект не найден.")
    try:
        version = await run_in_threadpool(review_version, source) if isinstance(source, Document) else None
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось прочитать оригинал PDF для проверки.") from None

    analysis = AnalysisState(
        analysis_id=str(uuid4()),
        dataset_id=request.dataset_id,
        mock=True,
        state="running",
    )
    analyses[analysis.analysis_id] = analysis
    background_tasks.add_task(finish_analysis, analysis, source, allow_model, version)
    return analysis


@app.get("/api/v1/analyses/{analysis_id}", responses={404: {}})
async def get_analysis(analysis_id: str) -> AnalysisState:
    if analysis := analyses.get(analysis_id):
        return analysis
    result = await run_in_threadpool(saved_result, analysis_id)
    return AnalysisState(analysis_id=result.analysis_id, dataset_id=result.dataset_id, mock=result.mock, state="completed")


@app.get(
    "/api/v1/analyses/{analysis_id}/result",
    response_model=AnalysisResult,
    responses={202: {"model": AnalysisState}, 404: {}},
)
async def get_result(analysis_id: str) -> Union[AnalysisResult, Response]:
    if analysis := analyses.get(analysis_id):
        return JSONResponse(analysis.model_dump(), status_code=202)
    return await run_in_threadpool(saved_result, analysis_id)


recognition = RecognitionQueue(read_library)


def library_or_error() -> dict[str, Document]:
    try:
        return read_library()
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось загрузить локальную библиотеку.") from None


def package_documents(
    draft_id: str | None, instruction_id: str | None,
) -> tuple[Document | None, Document | None]:
    library = library_or_error()
    draft = library.get(draft_id) if draft_id else None
    instruction = library.get(instruction_id) if instruction_id else None
    if (draft_id and draft is None) or (instruction_id and instruction is None):
        raise HTTPException(status_code=404, detail="Выбранный PDF проекта или инструкции не найден.")
    return draft, instruction


@app.get("/api/v1/package-check")
def get_package_check(draft_id: str | None = None, instruction_id: str | None = None) -> PackageCheck:
    draft, instruction = package_documents(draft_id, instruction_id)
    try:
        return package_readiness(draft, instruction)
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось прочитать текущие версии PDF.") from None


@app.post("/api/v1/package-check")
def run_package_check(request: PackageCheckRequest) -> PackageCheck:
    draft, instruction = package_documents(request.draft_id, request.instruction_id)
    try:
        check = package_readiness(draft, instruction)
        if not check.ready or draft is None or instruction is None:
            return check
        result = compare_package_deadlines(draft, instruction, check)
        current = package_readiness(*package_documents(request.draft_id, request.instruction_id))
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось прочитать текущие версии PDF.") from None
    if not current.ready or current.draft != check.draft or current.instruction != check.instruction:
        raise HTTPException(
            status_code=409, detail="PDF или OCR изменились во время проверки. Проверьте комплект повторно.",
        )
    return result


@app.post("/api/v1/package-report")
def package_report(request: PackageReportRequest) -> PackageReport:
    library = library_or_error()
    ids = list(dict.fromkeys(request.document_ids))
    if any(document_id not in library for document_id in ids):
        raise HTTPException(status_code=404, detail="Один из PDF комплекта недоступен.")
    report = build_package_report([library[document_id] for document_id in ids])
    report.model_auto_enabled = model_auto_enabled()
    if request.consent is not None:
        add_semantic_stage(report, version=request.consent.report_version, consent=request.consent)
    elif request.automatic_model and report.model_auto_enabled:
        add_semantic_stage(report, version=request.report_version)
    return report


def selected_documents(document_ids: list[str]) -> list[Document]:
    library = library_or_error()
    ids = list(dict.fromkeys(document_ids))
    if any(document_id not in library for document_id in ids):
        raise HTTPException(status_code=404, detail="Один из PDF комплекта недоступен.")
    return [library[document_id] for document_id in ids]


@app.post("/api/v1/package-spelling")
def package_spelling(request: SpellingRequest) -> SpellingReport:
    return check_package_spelling(selected_documents(request.document_ids))


@app.post("/api/v1/document-checklist")
def document_checklist(request: ChecklistRequest) -> ChecklistReport:
    return build_document_checklist(selected_documents(request.document_ids))


@app.get("/api/v1/library")
def list_documents() -> list[DocumentCard]:
    return [document.card() for document in library_or_error().values()]


def latest_document_analysis(document: Document) -> tuple[AnalysisResult | None, bool]:
    try:
        if not has_document_result(document.entry.id):
            return None, False
        results = current_results(document.entry.id, review_version(document), latest_only=True)
    except (OSError, sqlite3.Error, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось прочитать оригинал PDF или историю проверок.") from None
    return (results[0], False) if results else (None, True)


@app.get("/api/v1/library/{document_id}/completeness")
def document_completeness(document_id: str) -> DocumentReview:
    document = library_or_error().get(document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Документ не найден.")
    result, stale = latest_document_analysis(document)
    try:
        total_pages = pdf_page_count(document.path)
    except (OSError, RuntimeError):
        total_pages = None
    indexed = set(document.card().indexed_pages)
    missing_pages = [page for page in range(1, (total_pages or 0) + 1) if page not in indexed]
    return DocumentReview(result=result, stale=stale, total_pages=total_pages, missing_pages=missing_pages)


@app.get("/api/v1/library/ocr")
async def recognition_status() -> RecognitionStatus:
    return recognition.status()


@app.put("/api/v1/library/ocr")
async def configure_recognition(settings: RecognitionSettings) -> RecognitionStatus:
    try:
        recognition.configure(settings.automatic)
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось сохранить настройки OCR.") from None
    return recognition.status()


@app.post("/api/v1/library/{document_id}/ocr", status_code=202)
async def start_recognition(document_id: str) -> RecognitionStatus:
    library = await run_in_threadpool(library_or_error)
    document = library.get(document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Документ не найден.")
    recognition.submit(document)
    return recognition.status()


@app.post("/api/v1/library", status_code=201)
async def upload_document(
    request: Request, background_tasks: BackgroundTasks, filename: str,
    case_id: str | None = None, allow_model: bool = False,
) -> DocumentCard:
    card = await save_pdf_upload(request, filename, case_id, uploads_path(), recognize_on_upload=True)
    if allow_model:
        background_tasks.add_task(suggest_for_new_record, f"document:{card.id}")
    return card


async def save_pdf_upload(
    request: Request, filename: str, case_id: str | None, directory: Path, *, recognize_on_upload: bool = False,
) -> DocumentCard:
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=415, detail="Выберите PDF-файл.")
    case = await run_in_threadpool(case_for_assignment, case_id) if case_id is not None else None
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", filename[:-4])[:100].strip(" .")
    title = title or "Документ"
    upload_id = uuid4().hex
    path = directory / f"{upload_id}_{title}.pdf"
    entry = LibraryEntry(id=f"upload-{upload_id}", title=title, pdf=path)
    document = Document(entry=entry, path=path, ocr=None)
    try:
        async with staged_upload(request, directory, MAX_PDF_BYTES, "PDF", b"%PDF-") as staged:
            staged.replace(path)
        if case is not None:
            try:
                assign(document, case)
            except OSError:
                path.unlink(missing_ok=True)
                raise HTTPException(status_code=503, detail="Не удалось прикрепить PDF к делу.") from None
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось сохранить PDF.") from None
    if recognize_on_upload:
        recognition.submit(document)
    else:
        recognition.wake()
    return document.card()


@app.get("/api/v1/library/rubrics")
def list_rubrics() -> list[RubricGroup]:
    library = library_or_error()
    try:
        return list_groups(set(library))
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось загрузить рубрики.") from None


@app.post("/api/v1/library/rubrics", status_code=201)
def add_rubric(request: RubricTitle) -> RubricGroup:
    try:
        return create_rubric(request)
    except DuplicateRubric:
        raise HTTPException(status_code=409, detail="Рубрика с таким названием уже существует.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось сохранить рубрику.") from None


@app.put("/api/v1/library/{document_id}/rubric")
def assign_rubric(document_id: str, assignment: RubricAssignment) -> RubricAssignment:
    if document_id not in library_or_error():
        raise HTTPException(status_code=404, detail="Документ не найден.")
    try:
        set_rubric(document_id, assignment.rubric_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Рубрика не найдена.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось сохранить рубрику документа.") from None
    return assignment


@app.post("/api/v1/library/{document_id}/rubric/auto")
def auto_assign_rubric(document_id: str, request: AutoRubricRequest) -> RubricGroup:
    if not request.allow_model:
        raise HTTPException(status_code=403, detail="Подтвердите передачу согласованных выдержек для назначения рубрики.")
    document = library_or_error().get(document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Документ не найден.")
    try:
        return classify_document(document)
    except RubricNeedsReview as error:
        raise HTTPException(status_code=409, detail=str(error)) from None
    except RubricModelDisabled as error:
        raise HTTPException(status_code=503, detail=str(error)) from None
    except deepseek.ModelUnavailable:
        raise HTTPException(status_code=503, detail="DeepSeek недоступен. Повторите назначение рубрики позже.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось назначить рубрику документа.") from None


@app.get("/api/v1/library/{document_id}/pdf", response_class=FileResponse)
def open_pdf(document_id: str) -> FileResponse:
    document = library_or_error().get(document_id)
    if not document or not document.path.is_file():
        raise HTTPException(status_code=404, detail="Документ недоступен.")
    return FileResponse(document.path, media_type="application/pdf")


@app.post("/api/v1/library/search")
def search_documents(request: SearchRequest) -> SearchResult:
    library = library_or_error()
    if request.document_id is not None and request.document_id not in library:
        raise HTTPException(status_code=404, detail="Выбранный документ не найден.")
    return search(library, request)


@app.post("/api/v1/library/{document_id}/chat")
def document_chat(document_id: str, request: ChatRequest) -> ChatReply:
    document = library_or_error().get(document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Выбранный документ не найден.")
    return chat(document, request)


@app.get("/api/v1/library/{document_id}/relationships")
def document_relationships(document_id: str) -> list[Relationship]:
    library = library_or_error()
    document = library.get(document_id)
    if document is None:
        raise HTTPException(status_code=404, detail="Выбранный документ не найден.")
    return find_relationships(library, document)


def cases_or_error(library: dict[str, Document]) -> list[CaseInventory]:
    try:
        return inventory(library)
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось загрузить номенклатуру или опись.") from None


@app.get("/api/v1/library/cases")
def list_cases() -> list[CaseInventory]:
    return cases_or_error(library_or_error())


def add_case(request: CaseCreate) -> CaseInventory:
    try:
        return create_case(request)
    except DuplicateCaseIndex:
        raise HTTPException(status_code=409, detail="Дело с таким индексом уже есть.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось создать дело.") from None


@app.post("/api/v1/library/cases", status_code=201)
def add_case_route(request: CaseCreate, background_tasks: BackgroundTasks, allow_model: bool = False) -> CaseInventory:
    case = add_case(request)
    if allow_model:
        background_tasks.add_task(suggest_for_new_record, f"position:{case.id}")
    return case


@app.get("/api/v1/library/cases/{case_id}/settings")
def get_case_settings(case_id: str) -> CaseSettings:
    try:
        return case_settings(case_id)
    except KeyError:
        raise HTTPException(status_code=404, detail="Дело не найдено.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось загрузить настройки дела.") from None


@app.put("/api/v1/library/cases/{case_id}/settings")
def save_case_settings(case_id: str, request: CaseSettings) -> CaseSettings:
    try:
        return update_case(case_id, request)
    except KeyError:
        raise HTTPException(status_code=404, detail="Дело не найдено.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось сохранить настройки дела.") from None


@app.post("/api/v1/library/cases/{case_id}/chat")
def case_chat(case_id: str, request: CaseChatRequest) -> ChatReply:
    settings = get_case_settings(case_id)
    try:
        documents = {
            doc_id: document for doc_id, document in library_or_error().items()
            if assigned_case(document) == case_id
        }
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось загрузить документы дела.") from None
    return chat_case(documents, request, settings.instructions)


@app.get("/api/v1/library/archive", response_class=StreamingResponse)
def export_archive() -> StreamingResponse:
    library = library_or_error()
    cases = cases_or_error(library)
    if not any(case.documents for case in cases):
        raise HTTPException(status_code=409, detail="Для архива нужны документы с подтверждённым делом.")
    return archive_response(cases, library, "electronic-archive.zip")


def archive_case(case_id: str, library: dict[str, Document]) -> CaseInventory:
    case = next((item for item in cases_or_error(library) if item.id == case_id), None)
    if case is None:
        raise HTTPException(status_code=404, detail="Дело не найдено.")
    return case


def archive_checks(case: CaseInventory, library: dict[str, Document]) -> CaseChecks:
    checks: CaseChecks = {card.id: [] for card in case.documents}
    try:
        for card in case.documents:
            if not has_document_result(card.id):
                continue
            version = review_version(library[card.id])
            results = current_results(card.id, version)
            checks[card.id] = [(version[0], result) for result in reversed(results)]
    except (OSError, sqlite3.Error, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось прочитать оригиналы PDF или историю проверок.") from None
    return checks


@app.get("/api/v1/library/cases/{case_id}/completeness")
def case_completeness(case_id: str) -> dict[str, ReviewSummary]:
    library = library_or_error()
    case = archive_case(case_id, library)
    summaries = {}
    for card in case.documents:
        result, stale = latest_document_analysis(library[card.id])
        if result is None:
            summaries[card.id] = ReviewSummary(state="stale" if stale else "not_checked")
            continue
        summaries[card.id] = ReviewSummary(
            state="completed",
            needs_review=sum(check.status in {"needs_review", "external_source_unavailable"} for check in result.checks),
            mismatch=sum(check.status == "mismatch" for check in result.checks),
        )
    return summaries


@app.get("/api/v1/library/cases/{case_id}/archive/options")
def export_case_options(case_id: str) -> CaseArchiveOptions:
    library = library_or_error()
    case = archive_case(case_id, library)
    return case_archive_options(case, library, archive_checks(case, library))


@app.post("/api/v1/library/cases/{case_id}/archive", response_class=StreamingResponse)
def export_case_archive(case_id: str, request: CaseArchiveRequest) -> StreamingResponse:
    library = library_or_error()
    case = archive_case(case_id, library)
    return archive_response(
        [case], library, f"case-{case.id}.zip",
        case_copy=CaseCopy(request, archive_checks(case, library) if request.checks else {}),
    )


def archive_response(
    cases: list[CaseInventory], library: dict[str, Document], filename: str, *, case_copy: CaseCopy | None = None,
) -> StreamingResponse:
    try:
        output = TemporaryFile(mode="w+b")
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось подготовить временный файл архива.") from None
    try:
        if case_copy is None:
            build_archive(output, cases, library)
        else:
            build_archive(output, cases, library, case_copy=case_copy)
        size = output.tell()
        output.seek(0)
    except ArchiveSourceChanged as error:
        output.close()
        raise HTTPException(status_code=409, detail=str(error)) from None
    except OSError:
        output.close()
        raise HTTPException(status_code=503, detail="Не удалось прочитать PDF или записать архив.") from None
    except BaseException:
        output.close()
        raise

    return StreamingResponse(
        iter(lambda: output.read(CHUNK_SIZE), b""),
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Content-Length": str(size),
        },
        background=BackgroundTask(output.close),
    )


def case_for_assignment(case_id: str) -> CaseDefinition:
    try:
        case = case_catalog().get(case_id)
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось загрузить список дел.") from None
    if not case:
        raise HTTPException(status_code=404, detail="Дело не найдено в номенклатуре.")
    return case


@app.get("/api/v1/library/{document_id}/compare")
def compare_documents(document_id: str, previous_id: str) -> RevisionComparison:
    library = library_or_error()
    current, previous = library.get(document_id), library.get(previous_id)
    if current is None or previous is None:
        raise HTTPException(status_code=404, detail="Одна из редакций не найдена.")
    if current.entry.id == previous.entry.id:
        raise HTTPException(status_code=422, detail="Выберите две разные карточки.")
    try:
        return compare_revisions(previous, current)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from None
    except (OSError, RuntimeError):
        raise HTTPException(status_code=503, detail="Не удалось прочитать оригиналы для сравнения.") from None


@app.get("/api/v1/library/{document_id}/case-suggestion")
def recommend_case(document_id: str) -> Optional[CaseSuggestion]:
    document = library_or_error().get(document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Документ не найден.")
    try:
        return suggest_case(document, case_catalog())
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось загрузить номенклатуру.") from None


@app.put("/api/v1/library/{document_id}/case")
def file_document(document_id: str, assignment: CaseAssignment) -> CaseAssignment:
    document = library_or_error().get(document_id)
    if not document:
        raise HTTPException(status_code=404, detail="Документ не найден.")
    case = case_for_assignment(assignment.case_id)
    try:
        assign(document, case)
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось сохранить назначение.") from None
    return assignment


async def upload_scenario_pdf(request: Request, filename: str) -> DocumentCard:
    return await save_pdf_upload(request, filename, None, scenario_uploads_path(), recognize_on_upload=True)


app.include_router(create_router(upload_scenario_pdf))
