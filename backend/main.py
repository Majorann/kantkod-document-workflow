import asyncio
import re
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile, TemporaryFile
from typing import Optional, Union
from uuid import uuid4

from fastapi import BackgroundTasks, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, JSONResponse, StreamingResponse
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool

from .checks.completeness import analyze_completeness
from .core.archive import (
    ArchiveSourceChanged, CaseArchiveOptions, CaseArchiveRequest, CaseChecks, CaseCopy, CHUNK_SIZE,
    build_archive, case_archive_options,
)
from .core.document_relationships import Relationship, find_relationships
from .core.document_chat import CaseChatRequest, ChatReply, ChatRequest, chat, chat_case
from .core.document_search import SearchRequest, SearchResult, search
from .core.filing import (
    CaseAssignment, CaseCreate, CaseDefinition, CaseInventory, CaseSettings, DuplicateCaseIndex,
    CaseSuggestion, assign, assigned_case, case_catalog, case_settings, create_case, inventory, suggest_case, update_case,
)
from .core.library import Document, DocumentCard, LibraryEntry, read_library, uploads_path
from .core.recognition_queue import RecognitionQueue, RecognitionSettings, RecognitionStatus
from .core.revisions import RevisionComparison, compare_revisions
from .core.rubrics import (
    DuplicateRubric,
    RubricAssignment,
    RubricGroup,
    RubricTitle,
    create_rubric,
    list_groups,
    set_rubric,
)
from .schemas import AnalysisRequest, AnalysisResult, AnalysisState


@asynccontextmanager
async def lifespan(app: FastAPI):
    recognition.start()
    try:
        yield
    finally:
        await recognition.close()


app = FastAPI(title="КАНТКОД · Внутренний документооборот", lifespan=lifespan)
fixture_path = Path(__file__).resolve().parents[1] / "local" / "result.mock.json"
mock_results: dict[str, AnalysisResult] = {}
if fixture_path.is_file():
    mock_result = AnalysisResult.model_validate_json(fixture_path.read_text(encoding="utf-8"))
    mock_results[mock_result.dataset_id] = mock_result.model_copy(update={"mock": True})
analyses: dict[str, AnalysisState] = {}
analysis_results: dict[str, AnalysisResult] = {}
analysis_source_checksums: dict[str, Optional[str]] = {}
MAX_PDF_BYTES = 100 * 1024 * 1024


def find_analysis(analysis_id: str) -> AnalysisState:
    if analysis_id not in analyses:
        raise HTTPException(status_code=404, detail="Запуск не найден.")
    return analyses[analysis_id]


async def finish_analysis(
    analysis: AnalysisState, source: Union[Document, AnalysisResult], allow_model: bool,
) -> None:
    if isinstance(source, AnalysisResult):
        await asyncio.sleep(0.5)
        result = source.model_copy(update={"analysis_id": analysis.analysis_id})
    else:
        checks, mock = await run_in_threadpool(analyze_completeness, source, allow_model=allow_model)
        result = AnalysisResult(
            analysis_id=analysis.analysis_id,
            dataset_id=analysis.dataset_id,
            mock=mock,
            checks=checks,
        )
    analysis_results[analysis.analysis_id] = result
    if isinstance(source, Document):
        analysis_source_checksums[analysis.analysis_id] = source.ocr.sha256 if source.ocr else None
    analyses[analysis.analysis_id] = analysis.model_copy(update={"state": "completed", "mock": result.mock})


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

    analysis = AnalysisState(
        analysis_id=str(uuid4()),
        dataset_id=request.dataset_id,
        mock=True,
        state="running",
    )
    analyses[analysis.analysis_id] = analysis
    background_tasks.add_task(finish_analysis, analysis, source, allow_model)
    return analysis


@app.get("/api/v1/analyses/{analysis_id}", responses={404: {}})
async def get_analysis(analysis_id: str) -> AnalysisState:
    return find_analysis(analysis_id)


@app.get(
    "/api/v1/analyses/{analysis_id}/result",
    response_model=AnalysisResult,
    responses={202: {"model": AnalysisState}, 404: {}},
)
async def get_result(analysis_id: str) -> Union[AnalysisResult, Response]:
    analysis = find_analysis(analysis_id)
    if analysis.state == "running":
        return JSONResponse(analysis.model_dump(), status_code=202)
    return analysis_results[analysis_id]


recognition = RecognitionQueue(read_library)


def library_or_error() -> dict[str, Document]:
    try:
        return read_library()
    except (OSError, ValueError):
        raise HTTPException(status_code=503, detail="Не удалось загрузить локальную библиотеку.") from None


@app.get("/api/v1/library")
def list_documents() -> list[DocumentCard]:
    return [document.card() for document in library_or_error().values()]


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
async def upload_document(request: Request, filename: str, case_id: str | None = None) -> DocumentCard:
    if not filename.lower().endswith(".pdf"):
        raise HTTPException(status_code=415, detail="Выберите PDF-файл.")
    content_length = request.headers.get("content-length", "")
    if content_length.isascii() and content_length.isdecimal() and int(content_length) > MAX_PDF_BYTES:
        raise HTTPException(status_code=413, detail="Размер PDF превышает 100 МБ.")
    case = await run_in_threadpool(case_for_assignment, case_id) if case_id is not None else None
    title = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", filename[:-4])[:100].strip(" .")
    title = title or "Документ"
    upload_id = uuid4().hex
    directory = uploads_path()
    path = directory / f"{upload_id}_{title}.pdf"
    entry = LibraryEntry(id=f"upload-{upload_id}", title=title, pdf=path)
    document = Document(entry=entry, path=path, ocr=None)
    size = 0
    header = bytearray()
    temporary_path = None
    try:
        directory.mkdir(parents=True, exist_ok=True)
        with NamedTemporaryFile(dir=directory, suffix=".part", delete=False) as temporary:
            temporary_path = Path(temporary.name)
            async for chunk in request.stream():
                size += len(chunk)
                if size > MAX_PDF_BYTES:
                    raise HTTPException(status_code=413, detail="Размер PDF превышает 100 МБ.")
                header.extend(chunk[:max(0, 5 - len(header))])
                if len(header) == 5 and header != b"%PDF-":
                    raise HTTPException(status_code=415, detail="Файл не распознан как PDF.")
                temporary.write(chunk)
        if len(header) < 5:
            raise HTTPException(status_code=415, detail="Файл не распознан как PDF.")
        temporary_path.replace(path)
        if case is not None:
            try:
                assign(document, case)
            except OSError:
                path.unlink(missing_ok=True)
                raise HTTPException(status_code=503, detail="Не удалось прикрепить PDF к делу.") from None
    except OSError:
        raise HTTPException(status_code=503, detail="Не удалось сохранить PDF.") from None
    finally:
        if temporary_path is not None:
            temporary_path.unlink(missing_ok=True)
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


@app.post("/api/v1/library/cases", status_code=201)
def add_case(request: CaseCreate) -> CaseInventory:
    try:
        return create_case(request)
    except DuplicateCaseIndex:
        raise HTTPException(status_code=409, detail="Дело с таким индексом уже есть.") from None
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(status_code=503, detail="Не удалось создать дело.") from None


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


def archive_checks(case: CaseInventory) -> CaseChecks:
    checks = {document.id: [] for document in case.documents}
    for analysis_id, result in tuple(analysis_results.items()):
        if (result.dataset_id in checks and analysis_id in analysis_source_checksums
                and analyses[analysis_id].state == "completed"):
            checks[result.dataset_id].append((analysis_source_checksums[analysis_id], result))
    return checks


@app.get("/api/v1/library/cases/{case_id}/archive/options")
def export_case_options(case_id: str) -> CaseArchiveOptions:
    library = library_or_error()
    case = archive_case(case_id, library)
    return case_archive_options(case, library, archive_checks(case))


@app.post("/api/v1/library/cases/{case_id}/archive", response_class=StreamingResponse)
def export_case_archive(case_id: str, request: CaseArchiveRequest) -> StreamingResponse:
    library = library_or_error()
    case = archive_case(case_id, library)
    return archive_response(
        [case], library, f"case-{case.id}.zip", case_copy=CaseCopy(request, archive_checks(case) if request.checks else {}),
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
