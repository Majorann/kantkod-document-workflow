import json
import os
import re
from collections.abc import Hashable, Iterable, Sequence
from datetime import date
from typing import Literal, Optional, TypeVar

from pydantic import BaseModel, Field, ValidationError

from .. import deepseek
from .library import Document, DocumentCard
from .ocr import Fragment
from .semantic_embeddings import build_index, similarity_scores


NUMBER = re.compile(r"(?:№\s*|\bномер\s+|\b(?:приказ|постановление|письмо)\s+)(\d[\w/\-]*)", re.I)
MONTHS = {
    name: month for month, name in enumerate(
        "января февраля марта апреля мая июня июля августа сентября октября ноября декабря".split(), 1
    )
}
DATE = re.compile(
    r"\b(\d{4}-\d{2}-\d{2}|\d{1,2}\.\d{1,2}\.\d{4}|\d{1,2}\s+(?:"
    + "|".join(MONTHS)
    + r")\s+\d{4})\b",
    re.I,
)
LOOKUP = re.compile(r"\b(где|найди|найти|открой|покажи)\b", re.I)
OVERVIEW = re.compile(r"о\s+ч[её]м(?:\s+(?:(?:этот|данный)\s+)?(?:документ|акт|приказ|постановление))?[\s?!.]*\Z", re.I)
SIGNER = re.compile(r"\bкто\b.*\bподпис\w*|\bчья\s+подпись\b", re.I)
PERSON_NAME = r"[А-ЯЁ]\.\s*[А-ЯЁ]\.\s*[А-ЯЁ][а-яё-]+"
SIGNATURE = re.compile(
    r"(?m)^(?i:губернатор|министр|директор|руководитель)\b[^\n]*\n?(?:[^\n]+\n){0,1}"
    rf"\s*({PERSON_NAME})\s*$"
)
GOVERNOR_SIGNATURE_WITH_PUBLICATION_LINE = re.compile(
    r"(?m)^(?i:губернатор)[ \t]*\n"
    r"(?i:калининградской области)[ \t]*\n"
    r"(?:[а-яё]+[ \t]+)*официального[ \t]+опубликования\.[ \t]*\n"
    rf"[ \t]*({PERSON_NAME})[ \t]*$"
)
WORDS = re.compile(r"[^\W\d_]+", re.UNICODE)
STOP = set(
    "это этом этом документ документе документы кто что где когда какой какая какие как его ее оно он она "
    "или для над при был была есть про него ней где нужно найди найти открой покажи сказано номер от "
    "приказ постановление письмо письме вопрос сколько".split()
)
MIN_SEMANTIC_SIMILARITY = 0.82
KEYWORD_BOOST = 0.06
WindowValue = TypeVar("WindowValue")


class SearchRequest(BaseModel):
    question: str = Field(min_length=1, max_length=400)
    document_id: Optional[str] = None
    allow_model: bool = False


class Excerpt(BaseModel):
    document_id: str
    title: str
    page: int
    fragment_id: str
    quote: str
    pdf_url: str
    source_ids: tuple[str, ...] = Field(exclude=True)


class SearchResult(BaseModel):
    status: Literal["found", "choose_document", "answered", "excerpts", "no_evidence"]
    message: str
    answer: Optional[str] = None
    documents: list[DocumentCard] = Field(default_factory=list)
    evidence: list[Excerpt] = Field(default_factory=list)


class ModelAnswer(BaseModel):
    fragment_id: str
    answer: str = Field(min_length=1, max_length=350)


def document_date(value: str) -> Optional[date]:
    try:
        if "." in value:
            day, month, year = map(int, value.split("."))
            return date(year, month, day)
        parts = value.casefold().split()
        if len(parts) == 3:
            day, month_name, year = parts
            return date(int(year), MONTHS[month_name], int(day))
        return date.fromisoformat(value)
    except ValueError:
        return None


def keywords(text: str) -> set[str]:
    words = WORDS.findall(text.casefold().replace("ё", "е"))
    return {word[:-2] if len(word) >= 6 else word for word in words if len(word) > 2 and word not in STOP}


def make_excerpt(document: Document, page: int, fragments: list[Fragment]) -> Excerpt:
    first, last = fragments[0], fragments[-1]
    return Excerpt(
        document_id=document.entry.id,
        title=document.entry.title,
        page=page,
        fragment_id=f"{document.entry.id}:{first.fragment_id}:{last.line}",
        quote="\n".join(fragment.text for fragment in fragments),
        pdf_url=f"/api/v1/library/{document.entry.id}/pdf#page={page}",
        source_ids=tuple(fragment.fragment_id for fragment in fragments),
    )


def document_opening(document: Document) -> list[Excerpt]:
    if document.ocr is None:
        return []
    first_page = next((page for page in document.ocr.pages if page.number == 1), None)
    if first_page is None:
        return []
    fragments = [fragment for fragment in first_page.fragments if fragment.text.strip()][:12]
    return [make_excerpt(document, 1, fragments)] if fragments else []


def search_windows(documents: list[Document]):
    for document in documents:
        if not document.ocr:
            continue
        windows = []
        texts = []
        for page in document.ocr.pages:
            for index in range(len(page.fragments)):
                window = page.fragments[index:index + 3]
                text = " ".join(fragment.text for fragment in window)
                if text.strip():
                    windows.append((page.number, window))
                    texts.append(text)
        if windows:
            yield document, windows, tuple(texts)


def ranked_windows(
    question: str, groups: Iterable[Sequence[tuple[Hashable, WindowValue, str]]], *, limit: int = 6,
) -> list[WindowValue]:
    """Rank local passages with the same lexical and optional semantic scoring for all formats."""
    terms = keywords(question)
    if not terms:
        return []
    candidates = [(windows, tuple(text for _, _, text in windows)) for windows in groups if windows]
    if not candidates:
        return []
    similarities = similarity_scores(question, [texts for _, texts in candidates])
    ranked = []
    for group_index, (windows, texts) in enumerate(candidates):
        best = {}
        for index, ((location, value, _), text) in enumerate(zip(windows, texts)):
            matched = len(terms & keywords(text))
            score = float(matched)
            if similarities is not None:
                similarity = similarities[group_index][index]
                semantic_score = max(0.0, similarity - MIN_SEMANTIC_SIMILARITY)
                score = semantic_score + KEYWORD_BOOST * matched / len(terms)
            if score > best.get(location, (0, None))[0]:
                best[location] = (score, value)
        ranked.extend(best.values())
    ranked.sort(key=lambda hit: hit[0], reverse=True)
    return [value for _, value in ranked[:limit]]


def retrieve(documents: list[Document], question: str) -> list[Excerpt]:
    groups = (
        [(page, (document, page, window), text) for (page, window), text in zip(windows, texts)]
        for document, windows, texts in search_windows(documents)
    )
    return [make_excerpt(document, page, window) for document, page, window in ranked_windows(question, groups)]


def find_signatures(documents: list[Document]) -> list[tuple[str, Excerpt]]:
    signatures = []
    for document in documents:
        if not document.ocr:
            continue
        for page in document.ocr.pages:
            for index in range(max(0, len(page.fragments) - 6), len(page.fragments)):
                window = page.fragments[index:index + 3]
                match = SIGNATURE.search("\n".join(fragment.text for fragment in window))
                if match is None:
                    # OCR can interleave the neighboring publication clause with the signature block.
                    window = page.fragments[index:index + 4]
                    match = GOVERNOR_SIGNATURE_WITH_PUBLICATION_LINE.search(
                        "\n".join(fragment.text for fragment in window)
                    )
                if match:
                    signatures.append((match[1], make_excerpt(document, page.number, window)))
                    break
    return signatures


def answer_with_model(
    question: str, excerpts: list[Excerpt], library: dict[str, Document]
) -> tuple[Optional[ModelAnswer], str]:
    if os.getenv("DEEPSEEK_MODE") != "live" or os.getenv("DEEPSEEK_DATA_TRANSFER_APPROVED") != "true":
        return None, "Поиск выполнен локально. Проверьте найденные выдержки."
    permitted = {
        span.fragment_id: span for span in excerpts
        if set(span.source_ids) <= library[span.document_id].entry.approved_fragment_ids
        and len(span.quote) <= 600
    }
    if not permitted:
        return None, "Для DeepSeek нет разрешённых выдержек. Найденный текст доступен ниже."
    payload = [
        deepseek.Fragment(
            fragment_id=span.fragment_id,
            text=json.dumps(
                {"document_id": span.document_id, "page": span.page, "text": span.quote}, ensure_ascii=False
            ),
        ) for span in permitted.values()
    ]
    try:
        result = deepseek.request_json(
            payload,
            approved_fragment_ids=frozenset(permitted),
            question=question,
            instructions=(
                "Answer the supplied question using the fragments only. Return JSON with fragment_id and "
                "answer, an exact short contiguous quote from that fragment. If evidence is insufficient, "
                "return {\"no_answer\":true}."
            ),
        )
    except (deepseek.ModelUnavailable, deepseek.IncompleteModelResponse, ValueError, PermissionError):
        return None, "DeepSeek недоступен. Найденные документы и выдержки доступны ниже."
    if result.data == {"no_answer": True}:
        return None, "В найденных выдержках нет подтверждённого ответа."
    try:
        answer = ModelAnswer.model_validate(result.data)
    except ValidationError:
        return None, "DeepSeek не вернул ответ, который можно привязать к источнику."
    source = permitted.get(answer.fragment_id)
    if not source or not answer.answer.strip() or answer.answer not in source.quote:
        return None, "Ответ DeepSeek не подтверждается выбранным фрагментом."
    return answer, ""


def search(library: dict[str, Document], request: SearchRequest) -> SearchResult:
    documents = [library[request.document_id]] if request.document_id else list(library.values())
    question = request.question.strip()
    number = NUMBER.search(question)
    dated = DATE.search(question)
    if number and re.search(r"\b(?:приложени\w*|пункт\w*|страниц\w*)\s*$", question[:number.start()], re.I):
        number = None
    if dated and not (number or LOOKUP.search(question) or re.search(r"\bот\s*$", question[:dated.start()], re.I)
                      or not keywords(DATE.sub("", question))):
        dated = None
    if number:
        documents = [doc for doc in documents if (doc.entry.number or "").casefold() == number[1].casefold()]
    if dated:
        documents = [doc for doc in documents if doc.entry.date and doc.entry.date == document_date(dated[1])]
    cards = [doc.card() for doc in documents]
    if not documents:
        return SearchResult(status="no_evidence", message="В выбранной области поиска документы не найдены.")
    if number and len(documents) > 1:
        return SearchResult(
            status="choose_document", message="У нескольких документов этот номер. Выберите нужный.", documents=cards,
        )
    asks_content = re.search(r"\b(сказано|указано|упомянут\w*|описан\w*|подпис\w*)\b", question, re.I)
    without_requisites = DATE.sub("", NUMBER.sub("", question))
    if (number or dated) and not asks_content and (LOOKUP.search(question) or not keywords(without_requisites)):
        return SearchResult(status="found", message="Найдены документы по реквизитам.", documents=cards)

    if not any(card.indexed_pages for card in cards):
        return SearchResult(
            status="no_evidence", message="Для выбранных документов нет читаемого распознанного текста.", documents=cards,
        )
    if SIGNER.search(question) and len(documents) == 1:
        signatures = find_signatures(documents)
        if len(signatures) == 1:
            name, evidence = signatures[0]
            return SearchResult(
                status="answered", message="Подпись найдена в распознанном тексте.",
                answer=name, documents=cards, evidence=[evidence],
            )
        if signatures:
            return SearchResult(
                status="excerpts",
                message="В документе найдено несколько подписей. Нужна ручная сверка.",
                documents=cards, evidence=[evidence for _, evidence in signatures],
            )

    overview = request.document_id is not None and OVERVIEW.fullmatch(question) is not None
    excerpts = document_opening(documents[0]) if overview else retrieve(documents, question)
    if not excerpts:
        return SearchResult(
            status="no_evidence",
            message=("В OCR выбранного документа нет текста первой страницы. Откройте оригинал для сверки." if overview
                     else "В доступном тексте нет подтверждающего фрагмента. Страница могла остаться непрочитанной."),
            documents=cards if request.document_id or number or dated else [],
        )
    message = ("Начало документа по распознанному тексту." if overview
               else "Найдены выдержки. Подтверждённый короткий ответ не сформирован.")
    if request.allow_model:
        answer, model_message = answer_with_model(question, excerpts, library)
        if answer:
            evidence = [span for span in excerpts if span.fragment_id == answer.fragment_id]
            return SearchResult(
                status="answered", message="Ответ найден в источнике.", answer=answer.answer,
                documents=[library[span.document_id].card() for span in evidence], evidence=evidence,
            )
        message = f"{message} {model_message}" if overview else model_message
    ids = dict.fromkeys(span.document_id for span in excerpts)
    return SearchResult(
        status="excerpts", message=message, documents=[library[document_id].card() for document_id in ids], evidence=excerpts,
    )


if __name__ == "__main__":
    from argparse import ArgumentParser

    from .library import read_library

    parser = ArgumentParser(description="Подготовка семантического индекса локальной библиотеки.")
    parser.add_argument("--index", action="store_true", required=True, help="Сохранить векторы OCR в local/semantic-index.")
    parser.parse_args()
    try:
        count = build_index(texts for _, _, texts in search_windows(list(read_library().values())))
    except Exception as error:
        parser.exit(1, f"Не удалось построить индекс: {type(error).__name__}. Проверьте модель, зависимости и библиотеку.\n")
    print(f"Готов семантический индекс для документов с OCR: {count}.")
