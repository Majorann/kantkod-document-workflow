from typing import Literal, Optional

from pydantic import BaseModel


class AnalysisRequest(BaseModel):
    dataset_id: str


class AnalysisState(BaseModel):
    analysis_id: str
    dataset_id: str
    mock: bool
    state: Literal["running", "completed"]


class Position(BaseModel):
    id: str
    label: str


class Evidence(BaseModel):
    side: Literal["requirement", "offer", "context", "external"]
    fragment_id: str
    source: str
    locator: str
    quote: str


class Check(BaseModel):
    position: Position
    characteristic: str
    requirement: Optional[str]
    proposed_value: Optional[str]
    status: Literal["pass", "mismatch", "needs_review", "external_source_unavailable"]
    reason: str
    evidence: list[Evidence]


class AnalysisResult(BaseModel):
    analysis_id: str
    dataset_id: str
    mock: bool
    checks: list[Check]
