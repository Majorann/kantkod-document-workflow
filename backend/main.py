import asyncio
from pathlib import Path
from typing import Union
from uuid import uuid4

from fastapi import BackgroundTasks, FastAPI, HTTPException, Response
from fastapi.responses import JSONResponse

from .schemas import AnalysisRequest, AnalysisResult, AnalysisState


app = FastAPI(title="КАНТКОД · Внутренний документооборот")
fixture_path = Path(__file__).resolve().parents[1] / "local" / "result.mock.json"
mock_results: dict[str, AnalysisResult] = {}
if fixture_path.is_file():
    mock_result = AnalysisResult.model_validate_json(fixture_path.read_text(encoding="utf-8"))
    mock_results[mock_result.dataset_id] = mock_result.model_copy(update={"mock": True})
analyses: dict[str, AnalysisState] = {}


def find_analysis(analysis_id: str) -> AnalysisState:
    if analysis_id not in analyses:
        raise HTTPException(status_code=404, detail="Запуск не найден.")
    return analyses[analysis_id]


async def finish_mock(analysis: AnalysisState) -> None:
    # Give the demo screen enough time to display the in-progress state.
    await asyncio.sleep(0.5)
    analyses[analysis.analysis_id] = analysis.model_copy(update={"state": "completed"})


@app.post("/api/v1/analyses", status_code=202, responses={404: {}})
async def start_analysis(
    request: AnalysisRequest, background_tasks: BackgroundTasks
) -> AnalysisState:
    if request.dataset_id not in mock_results:
        raise HTTPException(status_code=404, detail="Комплект не найден.")

    analysis = AnalysisState(
        analysis_id=str(uuid4()),
        dataset_id=request.dataset_id,
        mock=True,
        state="running",
    )
    analyses[analysis.analysis_id] = analysis
    background_tasks.add_task(finish_mock, analysis)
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
    return mock_results[analysis.dataset_id].model_copy(update={"analysis_id": analysis_id})
