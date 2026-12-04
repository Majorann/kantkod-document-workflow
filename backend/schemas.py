from typing import Literal, Optional

from pydantic import BaseModel, Field, field_validator, model_validator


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
    side: Literal["reference", "appendix", "context", "external"]
    fragment_id: str
    source: str
    locator: str
    quote: str
    pdf_url: Optional[str] = None

    @field_validator("side", mode="before")
    @classmethod
    def legacy_side(cls, value):
        if value == "requirement":
            return "reference"
        if value == "offer":
            return "appendix"
        return value


class Check(BaseModel):
    position: Position
    characteristic: str
    expected_appendix: str
    found_page: Optional[int] = Field(default=None, ge=1)
    status: Literal["pass", "mismatch", "needs_review", "external_source_unavailable"]
    reason: str
    evidence: list[Evidence]

    @model_validator(mode="before")
    @classmethod
    def legacy_check(cls, value):
        if isinstance(value, dict) and "expected_appendix" not in value and "requirement" in value:
            return {**value, "expected_appendix": value["requirement"] or value["characteristic"]}
        return value


class AnalysisResult(BaseModel):
    analysis_id: str
    dataset_id: str
    mock: bool
    checks: list[Check]


class DocumentReview(BaseModel):
    result: Optional[AnalysisResult]
    stale: bool
    total_pages: Optional[int]
    missing_pages: list[int]


class ReviewSummary(BaseModel):
    state: Literal["not_checked", "stale", "completed"]
    needs_review: int = 0
    mismatch: int = 0
