import re
from itertools import groupby

from ..checks.package_deadline import ACTOR, CONDITIONAL_HEADING, PREPARES, PREPARATION_CUE, PRIMARY_CUE, REGISTRATION, parse_deadline
from ..core.document_search import DATE, NUMBER, document_date
from .documents import Text, make_source
from .models import PdfLocation, Source

VERIFIED_REPLY_DEADLINE = "verified_reply_deadline"
DEADLINE_QUESTION = re.compile(r"\b(?:срок\w*|сколько|в\s+течение\s+какого)\b", re.I)
REPEATED_CUE = re.compile(r"\b(?:повторн\w*\s+обращени\w*|обращени\w*,?\s+поступивш\w+\s+повторно)\b", re.I)
PLURAL_DEADLINES = re.compile(r"\b(?:какие|перечисли\w*|сравни\w*)\s+сроки\b", re.I)
ACT_LOOKUP = re.compile(
    r"^\s*(?:найди(?:те)?|открой(?:те)?|покажи(?:те)?|где)\s+(?:учебн\w+\s+)?"
    r"(?:порядок|инструкци\w*|постановлени\w*|приказ|распоряжени\w*|решени\w*|указ|регламент)\b", re.I,
)
REPLY = re.compile(r"\bответ\w*\b", re.I)
YEAR = re.compile(r"\b((?:19|20)\d{2})\s*(?:г(?:од\w*|\.)?)?\b", re.I)
HEADING = re.compile(
    r"^(?:учебн\w+\s+)?(?:порядок|инструкция|постановление|приказ|распоряжение|решение|указ|регламент)\b"
    r"\s*№\s*(?P<number>\d[\w/\-]*)\s+от\s+(?P<date>" + DATE.pattern + r")"
    r"(?:\s+г(?:ода|\.)?)?\s*\.?$",
    re.I,
)
DATED_HEADING = re.compile(
    r"^(?:учебн\w+\s+)?(?:порядок|инструкция|постановление|приказ|распоряжение|решение|указ|регламент)\b"
    r"(?:\s+[^№]{1,140}?)?\s+от\s+(?P<date>" + DATE.pattern + r")"
    r"(?:\s+г(?:ода|\.)?)?\s+№\s*(?P<number>\d[\w/\-]*)\s*\.?$",
    re.I,
)
NUMBERED = re.compile(r"^\d+(?:\.\d+)*[.)]\s+")
DURATION = (
    r"(?:в\s+течение|в\s+срок(?:\s+не\s+более)?|не\s+позднее(?:\s+(?:чем\s+)?через)?)\s+"
    r"(?P<value>\d{1,6}\s+(?:календарн(?:ых|ого|ый)|рабоч(?:их|его|ий))\s+(?:дней|дня|день))"
)
REPEATED = re.compile(
    rf"(?:\d+(?:\.\d+)*[.)]\s+)?Для\s+обращений,\s+поступивших\s+повторно,\s+"
    rf"(?P<actor>{ACTOR})\s+{PREPARES}\s+{DURATION}\s+(?P<registration>{REGISTRATION})\.",
    re.I,
)
REPEATED_DIRECT = re.compile(
    rf"(?:\d+(?:\.\d+)*[.)]\s+)?(?P<actor>{ACTOR})\s+готовит\s+ответ\s+на\s+повторное\s+обращение\s+"
    rf"{DURATION}\s+(?P<registration>{REGISTRATION})\.", re.I,
)
DURATION_RE = re.compile(DURATION, re.I)
REGISTRATION_RE = re.compile(REGISTRATION, re.I)


def opening(text: Text):
    page = [source for source in text.sources[:12] if isinstance(source.location, PdfLocation)
            and source.location.page == 1]
    matches = []
    for source in page:
        line = " ".join(source.quote.split())
        match = HEADING.fullmatch(line) or DATED_HEADING.fullmatch(line)
        if match and (date := document_date(match["date"])):
            matches.append((match["number"].casefold(), date, source))
    return matches[0] if len(matches) == 1 else None


def clauses(text: Text):
    for _, group in groupby(text.sources, key=lambda source: (source.location.page, source.origin)):
        parts = []
        for source in group:
            line = source.quote.strip()
            if parts and NUMBERED.match(line):
                parts = []
            if not parts and not (NUMBERED.match(line) or PREPARATION_CUE.search(line) or REPEATED_CUE.search(line)):
                continue
            parts.append(source)
            if line.endswith((".", "!", "?")):
                yield parts
                parts = []
        if parts:
            yield parts


def exact_terms(quote: str, kind: str):
    if kind == "repeat":
        match = REPEATED.fullmatch(quote) or REPEATED_DIRECT.fullmatch(quote)
        if match:
            return match["value"], match["registration"], match["actor"]
        return None
    primary, _ = parse_deadline(quote)
    if primary is None or not quote.endswith("."):
        return None
    duration = DURATION_RE.search(quote)
    registration = REGISTRATION_RE.search(quote)
    if duration and registration:
        return duration["value"], registration[0], primary.actor
    return None


def deadline_source(text: Text, parts: list[Source]):
    first = parts[0]
    return make_source(text.document, PdfLocation(
        page=first.location.page,
        fragment_ids=[fragment for part in parts for fragment in part.location.fragment_ids],
    ), "\n".join(part.quote for part in parts), first.origin)


def read_deadlines(text: Text, kinds=()):
    readings = []
    unresolved = []
    order = {source.id: index for index, source in enumerate(text.sources)}
    condition_start = next((index for index, source in enumerate(text.sources)
                            if CONDITIONAL_HEADING.fullmatch(" ".join(source.quote.split()))), len(order))
    for parts in clauses(text):
        quote = " ".join(" ".join(part.quote.split()) for part in parts)
        if not PREPARATION_CUE.search(quote):
            continue
        for kind, cue in (("primary", PRIMARY_CUE), ("repeat", REPEATED_CUE)):
            if (kinds and kind not in kinds) or not cue.search(quote):
                continue
            terms = exact_terms(quote, kind)
            if terms and order[parts[0].id] < condition_start:
                readings.append((kind, terms, parts))
            else:
                unresolved.append(parts)

    return readings, unresolved


def add_local_deadlines(texts: list[Text], output, kinds=()) -> list[Source]:
    sources = []
    for text in texts:
        if text.document.pdf is None or text.reason or text.skipped_pages or not text.document.unchanged():
            continue
        readings, unresolved = read_deadlines(text, kinds)
        if unresolved:
            continue
        for kind, (duration, registration, actor), parts in readings:
            if len(sources) == 12:
                return sources
            source = deadline_source(text, parts)
            request_kind = "первичное" if kind == "primary" else "повторное"
            label = f"{source.title} · {request_kind} обращение"
            detail = f"{duration} {registration}. Ответ готовит {actor}."
            output.add("confirmed", label, detail, sources=[source], code="local_document_deadline")
            sources.append(source)
    return sources


def answer_reply_deadline(query: str, texts: list[Text], output) -> list[Source] | None:
    primary = bool(PRIMARY_CUE.search(query))
    repeated = bool(REPEATED_CUE.search(query))
    lookup = bool(ACT_LOOKUP.search(query)) and not DEADLINE_QUESTION.search(query)
    if not lookup and (not DEADLINE_QUESTION.search(query) or (primary and repeated)
                       or not (primary or repeated or REPLY.search(query))):
        return None
    if not texts or any(text.document.pdf is None for text in texts):
        return None

    numbers = {match[1].casefold() for match in NUMBER.finditer(query)}
    if len(numbers) > 1:
        return None
    number = next(iter(numbers), None)
    dates = {document_date(match[0]) for match in DATE.finditer(query)}
    years = set() if dates else {int(match[1]) for match in YEAR.finditer(query)}
    if not number and not dates and not years and len(texts) > 1 and PLURAL_DEADLINES.search(query):
        kinds = {"primary"} if primary else {"repeat"} if repeated else set()
        sources = add_local_deadlines(texts, output, kinds)
        if sources:
            titles = {source.document_id: source.title for source in sources}
            names = ", ".join(f"«{title}»" for title in titles.values())
            output.summary = (f"Сверьте пункты о сроках в следующих документах: {names}. "
                              "Проверьте даты, действующие редакции и применимость к вашему обращению.")
            return sources
    if lookup and (not number or not (dates or years)):
        return None
    if len(dates) > 1 or None in dates or len(years) > 1 or (not number and len(texts) != 1):
        return None

    matches = []
    for text in texts:
        header = opening(text) if number or dates or years else None
        if number or dates or years:
            if not header:
                continue
            act_number, act_date, _ = header
            if (number and act_number != number
                    or dates and act_date not in dates
                    or years and act_date.year not in years):
                continue
        matches.append((text, header[2] if header else None))

    if len(matches) > 1:
        sources = [header for _, header in matches if header]
        output.summary = "Номер совпадает у нескольких документов. Укажите дату акта или выберите документ через @."
        output.add("needs_review", "Найдено несколько актов", sources=sources)
        return sources
    if not matches:
        return None

    text, heading = matches[0]
    if text.skipped_pages or text.reason or not text.sources or not text.document.unchanged():
        return None
    kinds = {"primary"} if primary or lookup else {"repeat"} if repeated else set()
    readings, unresolved = read_deadlines(text, kinds)
    if lookup and (len(readings) != 1 or unresolved):
        output.summary = f"Найден документ: {heading.quote.rstrip('.')}."
        output.add("confirmed", "Реквизиты подтверждены заголовком", sources=[heading], code="verified_act_heading")
        return [heading]
    if not readings:
        return None
    if len(readings) != 1 or unresolved:
        sources = [deadline_source(text, parts) for parts in [*(row[2] for row in readings), *unresolved][:8]]
        output.summary = ("В документе есть разные сроки. Уточните, о первичном или повторном обращении речь."
                          if not primary and not repeated and {row[0] for row in readings} == {"primary", "repeat"}
                          else "Найдено несколько применимых условий. Сверьте нужный пункт по цитатам.")
        output.add("needs_review", "Требуется определить применимый пункт", sources=sources)
        return sources

    kind, (duration, registration, actor), parts = readings[0]
    source = deadline_source(text, parts)
    evidence = [source, heading] if heading else [source]
    request_kind = "первичное" if kind == "primary" else "повторное"
    output.summary = f"Срок ответа на {request_kind} обращение — {duration} {registration}."
    if lookup:
        output.summary = f"Найден документ: {heading.quote.rstrip('.')}. {output.summary}"
    if re.search(r"\bкто\b|\bответственн", query, re.I):
        output.summary += f" Ответ готовит {actor}."
    output.add("confirmed", "Срок подтверждён текстом", sources=evidence, code=VERIFIED_REPLY_DEADLINE)
    return evidence
