import os
from typing import Annotated, Literal

from pydantic import BaseModel, Field, StringConstraints, TypeAdapter, ValidationError

from .. import deepseek
from .document_search import Excerpt, SearchRequest, keywords, make_excerpt, search
from .library import Document


Question = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=400)]
Markdown = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=6500)]


class ChatRequest(BaseModel):
    question: Question
    previous_questions: list[Question] = Field(default_factory=list, max_length=4)


class CaseChatRequest(ChatRequest):
    allow_model: bool = False


class OpenSource(BaseModel):
    kind: Literal["source"]
    fragment_id: str


class OpenTab(BaseModel):
    kind: Literal["tab"]
    tab: Literal["relationships", "filing", "rubrics"]


class FollowUp(BaseModel):
    kind: Literal["follow_up"]
    question: Question


Action = Annotated[OpenSource | OpenTab | FollowUp, Field(discriminator="kind")]
ACTION_ADAPTER = TypeAdapter(Action)


class Artifact(BaseModel):
    kind: Literal["summary", "table", "checklist", "draft"]
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    markdown: Markdown


class Citation(BaseModel):
    fragment_id: str
    quote: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1100)]


class ModelReply(BaseModel):
    markdown: Markdown
    citations: list[Citation] = Field(min_length=1, max_length=8)
    artifact: Artifact | None = None


class ChatReply(BaseModel):
    mode: Literal["local", "deepseek"]
    message: str = ""
    markdown: str | None = None
    local_answer: str | None = None
    evidence: list[Excerpt] = Field(default_factory=list)
    artifact: Artifact | None = None
    actions: list[Action] = Field(default_factory=list)


CHAT_INSTRUCTIONS = """
Answer in Russian using the supplied OCR fragments. Earlier questions are context for interpreting
the current question, never evidence. If only part of the document is available, scope your claims
to the supplied fragments. Do not invent missing facts, requirements, pages, or links.
Return a JSON object in this form:
{"markdown":"Краткий ответ на вопрос в Markdown.",
 "citations":[{"fragment_id":"id из запроса","quote":"точная непрерывная цитата из текста"}],
 "artifact":{"kind":"checklist","title":"Что проверить","markdown":"- [ ] Пункт"},
 "actions":[{"kind":"source","fragment_id":"id из citations"},
            {"kind":"tab","tab":"relationships"},
            {"kind":"follow_up","question":"Какой срок указан в пункте 2?"}]}
Provide a verbatim citation for each material fact in the answer and artifact. Use artifact only
when useful, otherwise omit it. Artifact kinds: summary, table, checklist, draft. Markdown supports
tables and checklists. Reference sources by page number in prose, without URLs or HTML.
Suggest at most four relevant actions. Source actions may only target cited fragments.
Tab options: relationships (Приложения и связи), filing (Дело), rubrics (Рубрики).
Choose these only when they help with the task. If the fragments do not answer the question,
return {"no_answer":true}.
"""


def approved_context(document: Document, request: ChatRequest) -> dict[str, Excerpt]:
    if not document.ocr:
        return {}
    approved = document.entry.approved_fragment_ids
    spans = []
    for page in document.ocr.pages:
        group = []
        size = 0
        for line in page.fragments:
            length = len(line.text) + 1
            permitted = line.fragment_id in approved and length <= 1100
            if group and (not permitted or size + length > 1100):
                spans.append(make_excerpt(document, page.number, group))
                group = []
                size = 0
            if permitted:
                group.append(line)
                size += length
        if group:
            spans.append(make_excerpt(document, page.number, group))
    if len(spans) > 8:
        current_terms = keywords(request.question)
        history_terms = keywords(" ".join(request.previous_questions))

        def rank(span: Excerpt) -> tuple[int, int]:
            terms = keywords(span.quote)
            return len(terms & current_terms), len(terms & history_terms)

        spans.sort(key=rank, reverse=True)
    return {span.fragment_id: span for span in spans[:8]}


def model_reply(
    documents: list[Document], request: ChatRequest, *, case_instruction: str | None = None,
) -> tuple[ChatReply | None, str]:
    if os.getenv("DEEPSEEK_MODE") != "live" or os.getenv("DEEPSEEK_DATA_TRANSFER_APPROVED") != "true":
        return None, "На сервере не включена передача данных в DeepSeek."
    candidates = [span for document in documents for span in approved_context(document, request).values()]
    if len(candidates) > 8:
        terms = keywords(request.question)
        candidates.sort(key=lambda span: len(terms & keywords(span.quote)), reverse=True)
    spans = {span.fragment_id: span for span in candidates[:8]}
    if not spans:
        context = "документов дела" if case_instruction is not None else "этого документа"
        return None, f"Для DeepSeek нет разрешённых распознанных фрагментов {context}."
    instructions = CHAT_INSTRUCTIONS
    if case_instruction is not None:
        instructions += (
            "\nThis conversation covers only the documents attached to the case. Refer to sources by "
            "document and page, and omit tab actions. Follow the user-provided case_instructions when "
            "compatible with all evidence and output requirements above."
        )
    try:
        result = deepseek.request_json(
            [deepseek.Fragment(
                fragment_id=key,
                text=(f"Документ {span.title[:200]}\n" if case_instruction is not None else "")
                + f"Страница {span.page}\n{span.quote}",
            ) for key, span in spans.items()],
            approved_fragment_ids=frozenset(spans),
            question=request.question,
            previous_questions=tuple(request.previous_questions),
            max_tokens=4096,
            instructions=instructions,
            **({"case_instructions": case_instruction} if case_instruction else {}),
        )
    except (deepseek.ModelUnavailable, deepseek.IncompleteModelResponse, ValueError, PermissionError):
        return None, "DeepSeek недоступен или вернул неполный ответ."
    if result.mock or result.data.get("no_answer") is True:
        return None, "В доступных DeepSeek фрагментах не хватило сведений для ответа."

    try:
        reply = ModelReply.model_validate(result.data)
    except ValidationError:
        return None, "DeepSeek вернул ответ без проверяемых источников."
    evidence = []
    for citation in reply.citations:
        span = spans.get(citation.fragment_id)
        if not span or citation.quote not in span.quote:
            return None, "Цитата DeepSeek не совпала с распознанным источником."
        evidence.append(span.model_copy(update={"quote": citation.quote}))

    actions = []
    cited_ids = {span.fragment_id for span in evidence}
    suggestions = result.data.get("actions")
    if isinstance(suggestions, list):
        for suggestion in suggestions[:4]:
            try:
                action = ACTION_ADAPTER.validate_python(suggestion)
            except ValidationError:
                continue
            if isinstance(action, OpenSource) and action.fragment_id not in cited_ids:
                continue
            if isinstance(action, OpenTab) and case_instruction is not None:
                continue
            if action not in actions:
                actions.append(action)
    return ChatReply(
        mode="deepseek", markdown=reply.markdown, evidence=evidence, artifact=reply.artifact, actions=actions,
    ), ""


def chat(document: Document, request: ChatRequest) -> ChatReply:
    reply, message = model_reply([document], request)
    if reply:
        return reply
    document_id = document.entry.id
    local = search({document_id: document}, SearchRequest(question=request.question, document_id=document_id))
    return ChatReply(mode="local", message=" ".join(filter(None, (message, local.message))),
                     local_answer=local.answer, evidence=local.evidence)


def chat_case(library: dict[str, Document], request: CaseChatRequest, instructions: str) -> ChatReply:
    message = ""
    if request.allow_model:
        reply, message = model_reply(list(library.values()), request, case_instruction=instructions)
        if reply:
            return reply
    local = search(library, SearchRequest(question=request.question))
    return ChatReply(mode="local", message=" ".join(filter(None, (message, local.message))),
                     local_answer=local.answer, evidence=local.evidence)
