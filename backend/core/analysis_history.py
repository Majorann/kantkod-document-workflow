import hashlib
import json
import sqlite3
from contextlib import closing, contextmanager

from ..schemas import AnalysisResult
from .library import Document, library_path


ReviewVersion = tuple[str, str]


def review_version(document: Document) -> ReviewVersion:
    pdf = hashlib.sha256()
    with document.path.open("rb") as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b""):
            pdf.update(chunk)
    evidence = hashlib.sha256(json.dumps([
        document.entry.number,
        document.entry.date.isoformat() if document.entry.date else None,
        document.ocr.model_dump_json(exclude={"source"}) if document.ocr else None,
        str(document.entry.appendix_check) if document.entry.appendix_check else None,
    ], ensure_ascii=False).encode("utf-8"))
    if document.entry.appendix_check is not None:
        try:
            packet = (library_path().parent / document.entry.appendix_check).read_bytes()
        except OSError:
            packet = b""
        evidence.update(packet)
    return pdf.hexdigest(), evidence.hexdigest()


def history_path():
    return library_path().parent / "analyses.sqlite3"


@contextmanager
def history_connection():
    path = history_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS completed_analyses (
                sequence INTEGER PRIMARY KEY,
                analysis_id TEXT NOT NULL UNIQUE,
                dataset_id TEXT NOT NULL,
                pdf_sha256 TEXT,
                evidence_sha256 TEXT,
                result TEXT NOT NULL
            )
        """)
        connection.execute("""
            CREATE INDEX IF NOT EXISTS analysis_by_document
            ON completed_analyses (dataset_id, pdf_sha256, evidence_sha256, sequence)
        """)
        yield connection


def save_result(result: AnalysisResult, version: ReviewVersion | None) -> None:
    with history_connection() as connection:
        connection.execute("""
            INSERT INTO completed_analyses (analysis_id, dataset_id, pdf_sha256, evidence_sha256, result)
            VALUES (?, ?, ?, ?, ?)
        """, (result.analysis_id, result.dataset_id, *(version or (None, None)), result.model_dump_json()))


def result_by_id(analysis_id: str) -> AnalysisResult | None:
    path = history_path()
    if not path.is_file():
        return None
    with history_connection() as connection:
        row = connection.execute(
            "SELECT result FROM completed_analyses WHERE analysis_id = ?", (analysis_id,),
        ).fetchone()
    return AnalysisResult.model_validate_json(row[0]) if row else None


def current_results(document_id: str, version: ReviewVersion, *, latest_only: bool = False) -> list[AnalysisResult]:
    path = history_path()
    if not path.is_file():
        return []
    with history_connection() as connection:
        rows = connection.execute("""
            SELECT result FROM completed_analyses
            WHERE dataset_id = ? AND pdf_sha256 = ? AND evidence_sha256 = ?
            ORDER BY sequence DESC LIMIT ?
        """, (document_id, *version, 1 if latest_only else -1)).fetchall()
    return [AnalysisResult.model_validate_json(row[0]) for row in rows]


def has_document_result(document_id: str) -> bool:
    path = history_path()
    if not path.is_file():
        return False
    with history_connection() as connection:
        return connection.execute("""
            SELECT 1 FROM completed_analyses WHERE dataset_id = ? AND pdf_sha256 IS NOT NULL LIMIT 1
        """, (document_id,)).fetchone() is not None
