import logging
import os
import re
import sqlite3
from collections import defaultdict
from contextlib import closing, contextmanager
from datetime import date as CalendarDate
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, StringConstraints, ValidationError

from backend import deepseek

from .document_relationships import REFERENCE, kind_key
from .document_search import Excerpt, document_date, keywords, make_excerpt
from .filing import assigned_case, case_catalog, nomenclature_sections
from .library import Document, library_path, read_library


logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/relationships", tags=["relationships"])
NodeKind = Literal["document", "position", "section"]
EdgeKind = Literal["basis", "section", "topic", "position", "attachment"]
ReviewStatus = Literal["pending", "confirmed", "rejected"]
ReviewDecision = Literal["confirmed", "rejected"]
ReferenceKey = tuple[str, str, CalendarDate]
ACTION = re.compile(
    r"(?P<basis>\b(?:в соответствии с|на основании|во исполнение|руководствуясь|согласно|"
    r"основан[оаы]? на)\b)|\b(?:внес\w*\s+изменен\w*|призн\w*\s+утративш\w*\s+силу|"
    r"отмен\w*|изменя\w*)\b",
    re.I,
)
HEADER_KIND = re.compile(r"^(?:постановление|указ|распоряжение|приказ|письмо)\b(?!\s+(?:о|об|обо)\b)", re.I)
CLAUSE = re.compile(r"[;!?]|\.\s+(?=[А-ЯЁ])")


class GraphNode(BaseModel):
    id: str
    kind: NodeKind
    title: str
    document_id: str | None = None
    number: str | None = None
    date: CalendarDate | None = None
    index: str | None = None


class BasisEvidence(BaseModel):
    reference: str
    target_kind: str
    target_number: str
    target_date: CalendarDate
    excerpt: Excerpt | None = None


class GraphEdge(BaseModel):
    id: str
    source: str
    target: str
    kind: EdgeKind
    status: ReviewStatus = "confirmed"
    reason: str | None = None
    evidence: BasisEvidence | None = None
    proposal_id: int | None = None


class GraphSnapshot(BaseModel):
    nodes: list[GraphNode]
    edges: list[GraphEdge]
    suggestions: list[GraphEdge]


class Proposal(BaseModel):
    target_id: str
    kind: Literal["section", "topic"]
    reason: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=500)]


class Decision(BaseModel):
    status: ReviewDecision


def graph_store_path() -> Path:
    return library_path().with_name("relationships.sqlite3")


@contextmanager
def graph_store():
    path = graph_store_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path)) as connection, connection:
        connection.execute("""
            CREATE TABLE IF NOT EXISTS proposals (
                id INTEGER PRIMARY KEY,
                source TEXT NOT NULL,
                target TEXT NOT NULL,
                kind TEXT NOT NULL CHECK(kind IN ('section', 'topic')),
                reason TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK(status IN ('pending', 'confirmed', 'rejected')),
                UNIQUE(source, target, kind)
            )
        """)
        yield connection


def reference_key(match: re.Match) -> ReferenceKey | None:
    moment = document_date(match["date_first"] or match["date_last"])
    if moment is None:
        return None
    number = match["number_first"] or match["number_last"]
    return kind_key(match["kind"]), number.casefold(), moment


def document_requisites(document: Document) -> tuple[str, str | None, CalendarDate | None]:
    entry = document.entry
    kind = kind_key(entry.title)
    if kind and entry.number and entry.date:
        return kind, entry.number, entry.date
    # A complete reference at the beginning of the title or in the first-page header supplies missing fields.
    first_page = next((p for p in document.ocr.pages if p.number == 1), None) if document.ocr else None
    beginnings = [entry.title.strip()]
    if first_page:
        lines = [line.text.strip() for line in first_page.fragments[:9]]
        beginnings.extend(" ".join(lines[index:index + 5]) for index in range(min(5, len(lines))))
    for beginning in beginnings:
        match = REFERENCE.match(beginning) if HEADER_KIND.match(beginning) else None
        if match is None:
            continue
        key = reference_key(match)
        if key and (not kind or kind == key[0]) and (not entry.number or entry.number.casefold() == key[1]) \
                and (not entry.date or entry.date == key[2]):
            return key[0], entry.number or (match["number_first"] or match["number_last"]), entry.date or key[2]
    return kind, entry.number, entry.date


def explicit_basis(text: str):
    for match in REFERENCE.finditer(text):
        prefix = CLAUSE.split(text[max(0, match.start() - 240):match.start()])[-1]
        action = next(reversed(list(ACTION.finditer(prefix))), None)
        key = reference_key(match)
        if action and action["basis"] and key:
            yield match, key


def basis_mentions(document: Document):
    if document.ocr is None:
        return
    for page in document.ocr.pages:
        for index, line in enumerate(page.fragments):
            context = page.fragments[max(0, index - 2):index + 3]
            start = sum(len(fragment.text) + 1 for fragment in page.fragments[max(0, index - 2):index])
            text = " ".join(fragment.text for fragment in context)
            for match, key in explicit_basis(text):
                if start <= match.start() < start + len(line.text):
                    yield match[0], key, make_excerpt(document, page.number, context)


def automatic_edge(source: str, target: str, kind: EdgeKind, **details) -> GraphEdge:
    return GraphEdge(id=f"{kind}/{source}/{target}", source=source, target=target, kind=kind, **details)


def catalog_records(library: dict[str, Document]):
    records: dict[str, GraphNode] = {}
    requisites: dict[ReferenceKey, list[str]] = defaultdict(list)
    for document_id, document in library.items():
        node_id = f"document:{document_id}"
        kind, number, moment = document_requisites(document)
        records[node_id] = GraphNode(
            id=node_id, kind="document", title=document.entry.title, document_id=document_id, number=number, date=moment,
        )
        if kind and number and moment:
            requisites[kind, number.casefold(), moment].append(node_id)
    cases = case_catalog()
    for item in cases.values():
        node_id = f"position:{item.id}"
        records[node_id] = GraphNode(id=node_id, kind="position", title=item.title, index=item.index)
    for section in nomenclature_sections():
        node_id = f"section:{section.id}"
        records[node_id] = GraphNode(id=node_id, kind="section", title=section.title, index=section.index)
    return records, requisites, cases


def add_bases(edges, source, mentions, records, requisites):
    for reference, key, excerpt in mentions:
        candidates = requisites.get(key, ())
        if len(candidates) != 1 or candidates[0] == source:
            continue
        target = records[candidates[0]]
        edge = automatic_edge(source, target.id, "basis", evidence=BasisEvidence(
            reference=reference, target_kind=key[0], target_number=key[1], target_date=key[2], excerpt=excerpt,
        ))
        edges.setdefault(edge.id, edge)


def proposal_edge(row) -> GraphEdge:
    proposal_id, source, target, kind, reason, status = row
    return GraphEdge(
        id=f"proposal:{proposal_id}", source=source, target=target, kind=kind, reason=reason,
        status=status, proposal_id=proposal_id,
    )


def read_graph(library: dict[str, Document]) -> GraphSnapshot:
    records, requisites, cases = catalog_records(library)
    edges: dict[str, GraphEdge] = {}
    for document_id, document in library.items():
        source = f"document:{document_id}"
        add_bases(edges, source, basis_mentions(document), records, requisites)
        links = [("position", f"position:{assigned_case(document)}"),
                 ("attachment", f"document:{document.entry.attachment_of}")]
        for kind, target in links:
            if target in records and target != source:
                edge = automatic_edge(source, target, kind)
                edges[edge.id] = edge
    for case in cases.values():
        source, target = f"position:{case.id}", f"section:{case.section_id}"
        if target in records:
            edge = automatic_edge(source, target, "section")
            edges[edge.id] = edge
        add_bases(edges, source, ((match[0], key, None) for match, key in explicit_basis(case.title)), records, requisites)
    suggestions = []
    if graph_store_path().is_file():
        with closing(sqlite3.connect(graph_store_path())) as store:
            rows = store.execute("SELECT id, source, target, kind, reason, status FROM proposals WHERE status != 'rejected' ORDER BY id")
            for row in rows:
                edge = proposal_edge(row)
                if edge.source not in records or edge.target not in records:
                    continue
                if f"{edge.kind}/{edge.source}/{edge.target}" in edges:
                    continue
                if edge.status == "confirmed":
                    edges[edge.id] = edge
                else:
                    suggestions.append(edge)
    return GraphSnapshot(nodes=list(records.values()), edges=list(edges.values()), suggestions=suggestions)


def save_proposals(source: GraphNode, candidates: dict[str, GraphNode], payload: list) -> None:
    proposals = []
    for raw in payload:
        try:
            proposed = Proposal.model_validate(raw)
        except ValidationError:
            continue
        target = candidates.get(proposed.target_id)
        if target is None or target.id == source.id:
            continue
        if proposed.kind == "section":
            if target.kind != "section" or source.kind == "section":
                continue
            endpoints = source.id, target.id
        else:
            endpoints = tuple(sorted((source.id, target.id)))
        proposals.append((*endpoints, proposed.kind, proposed.reason))
    if proposals:
        with graph_store() as store:
            store.executemany("INSERT OR IGNORE INTO proposals(source,target,kind,reason) VALUES(?,?,?,?)", proposals)


def suggest_for_new_record(source_id: str) -> None:
    # Catalog metadata is a distinct transfer scope. The existing provider also checks global consent.
    if os.getenv("KANTKOD_GRAPH_METADATA_TRANSFER_APPROVED") != "true" or os.getenv("DEEPSEEK_MODE") != "live":
        return
    try:
        records, _, _ = catalog_records(read_library())
        source = records.get(source_id)
        if source is None:
            return
        terms = keywords(source.title)
        ranked = sorted(
            (
                (len(terms & keywords(record.title)), record.id, record)
                for record in records.values() if record.id != source.id
            ),
            key=lambda item: (-item[0], item[1]),
        )
        # Reserve candidates for both thematic links and section suggestions.
        sections = [item[2] for item in ranked if item[2].kind == "section"][:3]
        others = [item[2] for item in ranked if item[2].kind != "section"][:7 - len(sections)]
        candidates = {record.id: record for record in [*sections, *others]}
        if not candidates:
            return
        fragments = [
            deepseek.Fragment(fragment_id=node.id, text=node.model_dump_json(exclude={"document_id"})[:1000])
            for node in [source, *candidates.values()]
        ]
        result = deepseek.request_json(
            fragments, approved_fragment_ids=frozenset(fragment.fragment_id for fragment in fragments),
            question=f"Предложи связи для записи {source.id}.",
            instructions=(
                'Верни {"suggestions":[{"target_id":"ID записи из фрагментов","kind":"section или topic",'
                '"reason":"конкретное основание по-русски"}]}. section допустим только для раздела. '
                'topic означает общую тему. Используй только сведения из карточек, при недостатке данных верни пустой список.'
            ),
        )
        proposals = result.data.get("suggestions")
        if isinstance(proposals, list):
            save_proposals(source, candidates, proposals[:12])
    except (OSError, ValueError, sqlite3.Error, deepseek.ModelUnavailable, deepseek.IncompleteModelResponse):
        logger.info("Relationship suggestions unavailable for %s", source_id)


@router.get("/graph")
def catalog_graph() -> GraphSnapshot:
    try:
        return read_graph(read_library())
    except (OSError, ValueError, sqlite3.Error):
        raise HTTPException(503, "Не удалось загрузить карту связей.") from None


@router.get("/revision")
def graph_revision() -> dict[str, str]:
    path = graph_store_path()
    try:
        stamp = str(path.stat().st_mtime_ns)
    except FileNotFoundError:
        stamp = ""
    return {"revision": stamp}


@router.put("/suggestions/{proposal_id}")
def decide_proposal(proposal_id: int, decision: Decision) -> GraphEdge:
    try:
        with graph_store() as store:
            store.execute("BEGIN IMMEDIATE")
            row = store.execute(
                "SELECT id, source, target, kind, reason, status FROM proposals WHERE id = ?", (proposal_id,),
            ).fetchone()
            if row is None:
                raise HTTPException(404, "Предложение не найдено.")
            if row[-1] not in ("pending", decision.status):
                raise HTTPException(409, "По предложению уже принято другое решение.")
            store.execute("UPDATE proposals SET status = ? WHERE id = ? AND status = 'pending'",
                          (decision.status, proposal_id))
            return proposal_edge((*row[:-1], decision.status))
    except (OSError, sqlite3.Error):
        raise HTTPException(503, "Не удалось сохранить решение по связи.") from None
