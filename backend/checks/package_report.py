import hashlib
import json
import re
from collections import defaultdict
from dataclasses import dataclass
from datetime import date
from itertools import pairwise
from typing import Literal

from pydantic import BaseModel, Field

from ..core.analysis_history import review_version
from ..core.appendix_draft import HEADING_START, fragments_through, heading_at_page_start
from ..core.document_relationships import ATTACHMENT, KIND, NUMBER, normalize_title
from ..core.document_search import DATE, Excerpt, document_date, make_excerpt
from ..core.library import Document
from ..core.ocr import pdf_page_count
from .completeness import (
    HEADING, REFERENCE as APPENDIX_REFERENCE, TO_THIS_ORDER, UNNUMBERED_HEADING, UNNUMBERED_REFERENCE, run_completeness,
)
from .package_deadline import PREPARATION_CUE, PRIMARY_CUE, DeadlineReading, read_deadline


DOCUMENT_KIND = KIND + r"|распоряжени\w*|инструкци\w*|регламент\w*|положени\w*|договор\w*|закон\w*"
ACT_NUMBER_SIGN = r"(?:№|\.?[ \t]*[nmнму][ \t]*2(?!\d)|[nн][qо°]|[mм](?=[ \t]+\d))"
# A number must end at a citation delimiter. An OCR mark inside the token
# must not turn its leading digits into the identity of a different act.
NUMBER_END = r"""(?=$|\s|[«»„“”"'():;\[\]]|[.,](?!\d))(?!\s*[?\ufffd*])"""
ACT_NUMBER = rf"{NUMBER}(?:\s*[-–]\s*(?:р[пг]?|фз|па)\b)?{NUMBER_END}"
REFERENCE_DETAILS = (
    rf"(?P<issuer>(?:[ \t]+[а-яё]+){{0,8}}?)[ \t]+"
    rf"(?:от\s+(?P<date_first>{DATE.pattern})\s*(?:г(?:ода|\.)?\s*)?"
    rf"{ACT_NUMBER_SIGN}\s*(?P<number_last>{ACT_NUMBER})"
    rf"|{ACT_NUMBER_SIGN}\s*(?P<number_first>{ACT_NUMBER})\s+от\s+(?P<date_last>{DATE.pattern}))"
)
PACKAGE_REFERENCE = re.compile(rf"\b(?P<kind>{DOCUMENT_KIND})\b{REFERENCE_DETAILS}", re.I)
KIND_START = re.compile(DOCUMENT_KIND, re.I)
CONDITION = re.compile(r"\b(?:в\s+течение|не\s+позднее|не\s+более|не\s+менее|в\s+размере|не\s+превышает)\b", re.I)
VALUE = re.compile(r"(?<!\w)[0-9]+(?:[.,][0-9]+)?(?!\w)")

AMENDED_ACT_LABEL = "Изменяемый акт"
AMENDABLE_KIND = r"постановлени[ея]|распоряжени[ея]|приказ[а]?|закон[а]?|указ[а]?|решени[ея]"
ACT_NAMES = {"пост": "постановление", "расп": "распоряжение", "прик": "приказ",
             "зако": "закон", "указ": "указ", "реше": "решение"}
CHANGE = r"(?:следующ(?:ее|ие)\s+)?изменени[ейя](?:\s+и\s+дополнени[йя])?"
AMENDMENT_CUE = re.compile(
    rf"^\s*(?:\d+(?:\.\d+)*\s*[.)]\s*)?"
    rf"(?:(?P<title>о\s+внесении\s+{CHANGE})|внести(?:\s+{CHANGE})?)"
    rf"\s+в\s+(?P<kind>{AMENDABLE_KIND})\b",
    re.I,
)
AMENDMENT_REFERENCE = re.compile(rf"(?P<kind>{AMENDABLE_KIND})\b{REFERENCE_DETAILS}", re.I)
ACT_HEADING = re.compile(rf"(?P<kind>{AMENDABLE_KIND})\b", re.I)
ACT_DATE_ONLY = re.compile(rf"(?:{AMENDABLE_KIND})\s+от\s+(?P<date>{DATE.pattern})", re.I)
ACT_NUMBER_FORM = re.compile(r"[0-9]+(?:[/\-][0-9]+)*(?:-(?:р[пг]?|фз|па))?", re.I)
PREAMBLE = re.compile(r"^(?:в соответствии|в целях|на основании)\b", re.I)
ISSUER_NOUN = re.compile(r"\b(правительств|администраци|губернатор|президент)[ояиа]?\b")
ActKey = tuple[str, date, str]


def document_kind(text: str) -> str:
    match = KIND_START.match(text)
    return match[0].casefold()[:4] if match else ""


class ReportConsent(BaseModel):
    report_version: str
    excerpt_ids: list[str] = Field(min_length=2, max_length=8)


class PackageReportRequest(BaseModel):
    document_ids: list[str] = Field(min_length=1)
    consent: ReportConsent | None = None
    automatic_model: bool = False
    report_version: str | None = None


class FileCoverage(BaseModel):
    document_id: str
    title: str
    state: Literal["checked", "partial", "not_checked"] = "not_checked"
    text_pages: int = 0
    total_pages: int | None = None
    reason: str = ""


class ReportLink(BaseModel):
    label: str
    state: Literal["matched", "mentioned", "needs_review"]
    reason: str
    evidence: list[Excerpt]
    appendix_candidate: bool = Field(default=False, exclude=True)


class ReportFinding(BaseModel):
    label: str
    state: Literal["mismatch", "needs_review"]
    source: Literal["local", "deepseek"] = "local"
    reason: str
    evidence: list[Excerpt]


class ReviewExcerpt(BaseModel):
    excerpt_id: str
    evidence: Excerpt


class ReviewPair(BaseModel):
    label: str
    excerpts: tuple[ReviewExcerpt, ReviewExcerpt]


class ModelStage(BaseModel):
    state: Literal["completed", "not_enabled", "unavailable"] = "not_enabled"
    reason: str = "Отправка выдержек в DeepSeek не запрошена."
    excerpts_seen: int | None = None
    checks: list[str] = Field(default_factory=list)
    suggestions_count: int | None = None


class PackageReport(BaseModel):
    report_version: str
    documents: list[FileCoverage]
    links: list[ReportLink]
    findings: list[ReportFinding]
    deadline_comparisons: int
    review_pairs: list[ReviewPair]
    deepseek: ModelStage = Field(default_factory=ModelStage)
    model_auto_enabled: bool = False
    auto_excerpt_pool: list[ReviewExcerpt] = Field(default_factory=list, exclude=True)


@dataclass(frozen=True)
class ReportFile:
    document: Document
    coverage: FileCoverage
    version: tuple[str, str] | None
    opening: tuple[Excerpt, ...]


def digest(value: object) -> str:
    return hashlib.sha256(json.dumps(value, ensure_ascii=False).encode("utf-8")).hexdigest()


def inspect_file(document: Document) -> ReportFile:
    coverage = FileCoverage(document_id=document.entry.id, title=document.entry.title)
    try:
        version = review_version(document)
    except OSError:
        coverage.reason = "Не удалось прочитать оригинал PDF."
        return ReportFile(document, coverage, None, ())
    try:
        coverage.total_pages = pdf_page_count(document.path)
    except (OSError, RuntimeError):
        coverage.reason = "Не удалось сверить номера страниц с оригиналом PDF."
        return ReportFile(document, coverage, version, ())
    if document.ocr is None or document.ocr.sha256 != version[0]:
        coverage.reason = "Нет сохранённого OCR для текущей версии PDF."
        return ReportFile(document, coverage, version, ())

    pages = [page.number for page in document.ocr.pages]
    expected = set(range(1, coverage.total_pages + 1))
    if len(set(pages)) != len(pages) or set(pages) - expected:
        coverage.reason = "В OCR обнаружены повторяющиеся или недопустимые номера страниц."
        return ReportFile(document, coverage, version, ())
    with_text = {page.number for page in document.ocr.pages if any(fragment.text.strip() for fragment in page.fragments)}
    coverage.text_pages = len(with_text)
    if not with_text:
        coverage.reason = "OCR не нашёл читаемого текста."
        return ReportFile(document, coverage, version, ())

    missing = sorted(expected - with_text)
    if missing:
        coverage.state = "partial"
        coverage.reason = "Нет OCR-текста на страницах " + ", ".join(map(str, missing)) + "."
    else:
        coverage.state = "checked"
        coverage.reason = "OCR нашёл текст на всех страницах."

    first_page = next((page for page in document.ocr.pages if page.number == 1), None)
    if first_page is None:
        return ReportFile(document, coverage, version, ())
    fragments = [fragment for fragment in first_page.fragments[:10] if fragment.text.strip()]
    return ReportFile(document, coverage, version, tuple(
        make_excerpt(document, 1, fragments[index:index + 3]) for index in range(len(fragments))
    ))


def reference_key(match) -> tuple[str, date, str] | None:
    date_value = document_date(match["date_first"] or match["date_last"])
    if date_value is None:
        return None
    number = match["number_first"] or match["number_last"]
    return document_kind(match["kind"]), date_value, normalize_number(number)


def normalize_number(number: str) -> str:
    return "".join(number.split()).replace("–", "-").casefold()


@dataclass(frozen=True)
class Amendment:
    key: ActKey | None
    issuer: str
    source: Excerpt


@dataclass(frozen=True)
class ActHeading:
    file: ReportFile
    kind: str | None = None
    act_date: date | None = None
    key: ActKey | None = None
    evidence: Excerpt | None = None


def amendment_key(match: re.Match | None) -> ActKey | None:
    if match is None or (key := reference_key(match)) is None or not ACT_NUMBER_FORM.fullmatch(key[2]):
        return None
    # A space inside the number can make the existing reference pattern stop at its first digits.
    if match["number_last"] and re.match(r"\s+[0-9]", match.string[match.end():]):
        return None
    return match["kind"].casefold()[:4], key[1], key[2]


def issuer_text(text: str) -> str:
    return ISSUER_NOUN.sub(r"\1", normalize_title(text))


def read_act_heading(file: ReportFile) -> ActHeading:
    if not file.opening:
        return ActHeading(file)
    page = next(page for page in file.document.ocr.pages if page.number == 1)
    fragments = [line for line in page.fragments[:10] if line.text.strip()]
    for index, line in enumerate(fragments[:6]):
        if not (heading := ACT_HEADING.match(line.text.strip())):
            continue
        nearby = fragments[index:index + 3]
        text = " ".join(part.text for part in nearby)
        start = len(text) - len(text.lstrip())
        match = AMENDMENT_REFERENCE.match(text, start)
        if match and match["issuer"].strip().casefold().startswith(("о ", "об ", "в ")):
            match = None
        if (key := amendment_key(match)) is not None:
            cite = make_excerpt(file.document, 1, [*fragments[:index], *fragments_through(nearby, match.end())])
            return ActHeading(file, key[0], key[1], key, cite)
        partial = ACT_DATE_ONLY.match(text, start)
        return ActHeading(file, heading["kind"].casefold()[:4], document_date(partial["date"]) if partial else None)
    return ActHeading(file)


def read_amendments(file: ReportFile, replaced_mentions: set[tuple[str, str, str]]) -> list[Amendment]:
    titles, clauses = [], []
    document = file.document
    for page in document.ocr.pages:
        in_preamble = False
        quotes = 0
        for index, fragment in enumerate(page.fragments):
            in_preamble |= bool(PREAMBLE.match(fragment.text.lstrip()))
            nearby = page.fragments[index:index + 5]
            text = " ".join(part.text for part in nearby)
            cue = AMENDMENT_CUE.match(text) if quotes == 0 else None
            quotes = max(0, quotes + fragment.text.count("«") - fragment.text.count("»"))
            if not cue or (cue["title"] and (page.number != 1 or index >= 10 or in_preamble)):
                continue

            start = cue.start("kind")
            match = AMENDMENT_REFERENCE.match(text, start)
            evidence = fragments_through(nearby, match.end()) if match else nearby[:3]
            source = make_excerpt(document, page.number, evidence)
            amendment = Amendment(amendment_key(match), issuer_text(match["issuer"]) if match else "", source)
            (titles if cue["title"] else clauses).append(amendment)
            if mention := PACKAGE_REFERENCE.match(text, start):
                first = fragments_through(nearby, start)[-1]
                replaced_mentions.add((document.entry.id, first.fragment_id, mention[0]))

    # The operative clause takes precedence over a repeated reference in the title.
    unique = {}
    for amendment in clauses or titles:
        unique.setdefault(amendment.key or (amendment.source.page, amendment.source.quote), amendment)
    return list(unique.values())


def amendment_link(amendment: Amendment, headings: list[ActHeading], *, complete: bool) -> ReportLink:
    source = amendment.source

    def review(reason: str) -> ReportLink:
        return ReportLink(label=AMENDED_ACT_LABEL, state="needs_review", reason=reason, evidence=[source])

    if amendment.key is None:
        return review("В распознанном тексте не удалось однозначно прочитать реквизиты изменяемого акта.")
    if not complete:
        return review("OCR комплекта неполный. Наличие изменяемого акта требует сверки.")

    kind, act_date, number = amendment.key
    citation = f"{ACT_NAMES[kind]} № {number} от {act_date:%d.%m.%Y}"
    # A PDF with no readable cover can still be the referenced act. Only rule it out on known differences.
    candidates = [heading for heading in headings if (
        heading.file.coverage.document_id != source.document_id
        and heading.kind in (None, kind) and heading.act_date in (None, act_date)
        and heading.key in (None, amendment.key)
    )]
    if len(candidates) > 1:
        return review("По доступным реквизитам в пачке несколько возможных PDF.")
    if candidates:
        target = candidates[0]
        if target.evidence is None:
            return review("Реквизиты возможного целевого PDF требуют сверки по оригиналу.")
        if amendment.issuer and f" {amendment.issuer} " not in f" {issuer_text(target.evidence.quote)} ":
            return review("По заголовку PDF не удалось подтвердить, какой орган издал акт.")
        return ReportLink(
            label=AMENDED_ACT_LABEL, state="matched", reason=f"Найден изменяемый акт · {citation}",
            evidence=[source, target.evidence],
        )
    return ReportLink(label=AMENDED_ACT_LABEL, state="mentioned", reason=f"Добавьте {citation}", evidence=[source])


def resolve_mentions(files: list[ReportFile]) -> tuple[list[ReportLink], list[ReportFinding], set[frozenset[str]]]:
    identities = defaultdict(dict)
    titles = defaultdict(dict)
    own_identity = {}
    headings = [read_act_heading(file) for file in files]
    for file in files:
        entry = file.document.entry
        # A heading must begin a line on the first page. A citation in a body sentence is not an identity.
        heading = next(
            ((key, cite) for cite in file.opening
             if (match := PACKAGE_REFERENCE.match(" ".join(cite.quote.split()))) and (key := reference_key(match))),
            None,
        )
        if heading:
            own_identity[entry.id] = heading[0]
            identities[heading[0]][entry.id] = heading[1]
        kind = document_kind(entry.title)
        if kind and entry.date and entry.number:
            key = kind, entry.date, normalize_number(entry.number)
            own_identity.setdefault(entry.id, key)
            identities[key].setdefault(entry.id, None)
        for cite in file.opening:
            title = normalize_title(cite.quote.splitlines()[0])
            if title:
                titles[title][entry.id] = cite

    links, findings, explicit_pairs = [], [], set()
    for file in files:
        document = file.document
        document_id = document.entry.id
        appendix_mentions = []
        for page in document.ocr.pages:
            for index, fragment in enumerate(page.fragments):
                window = page.fragments[index:index + 2]
                reference_window = page.fragments[index:index + 4]
                combined = " ".join(line.text for line in reference_window)
                for match in PACKAGE_REFERENCE.finditer(combined):
                    if match.start() >= len(fragment.text):
                        continue
                    key = reference_key(match)
                    if key is not None and key != own_identity.get(document_id):
                        cite = make_excerpt(document, page.number, fragments_through(reference_window, match.end()))
                        matches = {doc_id: target for doc_id, target in identities.get(key, {}).items() if doc_id != document_id}
                        uncertain = [heading for heading in headings if heading.key is None
                                     and heading.kind in (None, key[0]) and heading.act_date in (None, key[1])]
                        if uncertain:
                            link = ReportLink(
                                label=match[0], state="needs_review", evidence=[cite],
                                reason="Реквизиты одного или нескольких PDF, включая возможную ссылку на сам документ, "
                                       "не удалось прочитать полностью. Сверьте первые страницы с оригиналами.",
                            )
                        else:
                            link = mention_link(match[0], cite, matches)
                        links.append(link)
                        if link.state == "matched":
                            explicit_pairs.add(frozenset(item.document_id for item in link.evidence))
                named = ATTACHMENT.search(fragment.text)
                if named:
                    label = named[1].strip()
                    if not label and len(window) > 1:
                        label = window[1].text.strip()
                    if label:
                        cite = make_excerpt(document, page.number, [fragment] if named[1].strip() else window)
                        matches = {
                            doc_id: target for doc_id, target in titles.get(normalize_title(label), {}).items()
                            if doc_id != document_id
                        }
                        links.append(mention_link(f"Приложение: {label}", cite, matches, title_only=True))
                if not HEADING.match(fragment.text) and (
                    APPENDIX_REFERENCE.search(fragment.text) or UNNUMBERED_REFERENCE.search(fragment.text)
                ):
                    appendix_mentions.append(make_excerpt(document, page.number, [fragment]))

        if appendix_mentions or document.entry.appendix_check is not None:
            appendix_links, appendix_findings = appendix_results(file, own_identity.get(document_id))
            covered = defaultdict(list)
            for link in appendix_links:
                covered[link.evidence[0].page].append(link.evidence[0].quote)
            for mention in appendix_mentions:
                if not any(
                    mention.quote in quote or quote in mention.quote for quote in covered[mention.page]
                ):
                    appendix_links.append(ReportLink(
                        label="Упоминание приложения", state="needs_review",
                        reason="Связь с заголовком приложения пока не подтверждена.",
                        evidence=[mention],
                    ))
            links.extend(appendix_links)
            findings.extend(appendix_findings)
    return links, findings, explicit_pairs


def mention_link(label: str, source: Excerpt, matches: dict[str, Excerpt | None], *, title_only: bool = False) -> ReportLink:
    if len(matches) > 1:
        return ReportLink(label=label, state="needs_review", reason="В комплекте несколько подходящих PDF.", evidence=[source])
    target = next(iter(matches.values()), None)
    if target is None:
        if matches:
            return ReportLink(label=label, state="needs_review", evidence=[source],
                              reason="Реквизиты возможного PDF найдены в карточке, но не подтверждены на странице. Сверьте оригинал.")
        reason = "Ссылка найдена, но документ с такими реквизитами среди загруженных PDF не подтверждён."
        return ReportLink(label=label, state="mentioned", reason=reason, evidence=[source])
    if title_only:
        return ReportLink(
            label=label, state="needs_review",
            reason="Заголовок совпал с упоминанием приложения. Принадлежность нужно сверить.",
            evidence=[source, target],
        )
    return ReportLink(
        label=label, state="matched", reason="Реквизиты ссылки совпали с реквизитами на первой странице PDF.",
        evidence=[source, target],
    )


def unnumbered_appendix(
    file: ReportFile, act_key: tuple[str, date, str] | None,
) -> tuple[Excerpt | None, int | None]:
    if file.coverage.state != "checked" or act_key is None or act_key[0] != "пост":
        return None, None

    document = file.document
    first_heading_page = None
    matches = []
    for page in sorted(document.ocr.pages, key=lambda page: page.number):
        if page.number == 1:
            continue
        fragments = [fragment for fragment in page.fragments[:6] if fragment.text.strip()]
        if fragments and fragments[0].text.strip().isdecimal():
            fragments = fragments[1:]
        if not fragments or not HEADING_START.match(fragments[0].text):
            continue
        first_heading_page = first_heading_page or page.number
        text = " ".join(fragment.text for fragment in fragments)
        if not UNNUMBERED_HEADING.match(text):
            continue
        reference = PACKAGE_REFERENCE.search(text)
        if reference is not None and reference_key(reference) == act_key:
            matches.append(make_excerpt(document, page.number, fragments_through(fragments, reference.end())))

    return (matches[0] if len(matches) == 1 else None), first_heading_page


def appendix_results(
    file: ReportFile, act_key: tuple[str, date, str] | None,
) -> tuple[list[ReportLink], list[ReportFinding]]:
    links, findings = [], []
    document = file.document
    heading, first_heading_page = unnumbered_appendix(file, act_key)
    for check in run_completeness(document):
        quotes = []
        has_reference = False
        for item in check.evidence:
            if item.side not in {"reference", "appendix", "context"}:
                continue
            url, _, anchor = (item.pdf_url or "").partition("#page=")
            if url != document.card().pdf_url or not anchor.isdecimal():
                continue
            quotes.append(Excerpt(
                document_id=document.entry.id, title=document.entry.title, page=int(anchor),
                fragment_id=item.fragment_id, quote=item.quote, pdf_url=item.pdf_url, source_ids=(item.fragment_id,),
            ))
            has_reference = has_reference or item.side == "reference"
        if not has_reference:
            continue
        label = check.expected_appendix
        if (
            check.status == "needs_review" and heading is not None and first_heading_page is not None
            and len(quotes) == 1 and quotes[0].page < first_heading_page
            and UNNUMBERED_REFERENCE.search(quotes[0].quote) and not TO_THIS_ORDER.search(quotes[0].quote)
        ):
            links.append(ReportLink(
                label="Приложение без номера", state="needs_review", appendix_candidate=True,
                reason="После отсылки найден один заголовок приложения с реквизитами этого постановления. Сверьте обе страницы.",
                evidence=[quotes[0], heading],
            ))
            continue
        state = "matched" if check.status == "pass" else "needs_review" if check.status == "needs_review" else "mentioned"
        links.append(ReportLink(label=label, state=state, reason=check.reason, evidence=quotes))
        # A same-number heading is only a candidate: the parent can still be different.
        # Keep each candidate separate so that both exact passages can be approved for review.
        if state == "needs_review" and len(quotes) == 1:
            expected = re.search(r"№\s*(\d+)", label)
            if expected:
                for page in document.ocr.pages:
                    draft = heading_at_page_start(page.fragments)
                    if draft and draft.number == expected[1] and page.number > quotes[0].page:
                        candidate = make_excerpt(document, page.number, draft.fragments)
                        links.append(ReportLink(
                            label=label, state="needs_review", appendix_candidate=True,
                            reason="Найден заголовок с таким номером. Принадлежность к разделу требует сверки.",
                            evidence=[quotes[0], candidate],
                        ))
        if check.status == "mismatch" and file.coverage.state == "checked":
            findings.append(ReportFinding(label=label, state="mismatch", reason=check.reason, evidence=quotes))
    return links, findings


def deadline_results(
    files: list[ReportFile], explicit_pairs: set[frozenset[str]],
) -> tuple[list[ReportLink], list[ReportFinding], int]:
    readings: dict[str, DeadlineReading] = {}
    groups = defaultdict(list)
    for file in files:
        if file.coverage.state != "checked":
            continue
        document_id = file.document.entry.id
        reading = read_deadline(file.document, "draft", page_count=file.coverage.total_pages)
        if reading.deadline is not None:
            readings[document_id] = reading
            groups[(reading.deadline.actor, reading.deadline.unit)].append(document_id)

    # Read each file once. Compare explicit links and neighbouring values within the same supported duty.
    related = set()
    for pair in explicit_pairs:
        first_id, second_id = pair
        if first_id in readings and second_id in readings:
            first, second = readings[first_id].deadline, readings[second_id].deadline
            if (first.actor, first.unit) == (second.actor, second.unit):
                related.add(pair)
    for group in groups.values():
        ordered = sorted(group, key=lambda doc_id: readings[doc_id].deadline.days)
        related.update(frozenset(pair) for pair in pairwise(ordered))

    titles = {file.document.entry.id: file.document.entry.title for file in files}
    links, findings = [], []
    for pair in sorted(map(sorted, related)):
        first, second = (readings[doc_id] for doc_id in pair)
        evidence = [
            Excerpt(
                document_id=item.document_id, title=titles[item.document_id], page=item.page,
                fragment_id=digest([item.document_id, item.page, item.quote]), quote=item.quote,
                pdf_url=item.pdf_url, source_ids=(),
            )
            for item in [*first.evidence, *second.evidence]
        ]
        confirmed = frozenset(pair) in explicit_pairs
        label = "Срок подготовки ответа на первичное обращение"
        links.append(ReportLink(
            label=label, state="matched" if confirmed else "needs_review",
            reason="Совпали условия обязанности. " + (
                "Между PDF есть явная ссылка." if confirmed else "Прямая связь между PDF не подтверждена."
            ),
            evidence=evidence,
        ))
        if first.deadline.days != second.deadline.days:
            unit = "рабочих" if first.deadline.unit == "working" else "календарных"
            reason = f"В цитатах указано {first.deadline.days} и {second.deadline.days} {unit} дней."
            if not confirmed:
                reason += " Проверьте, регулируют ли документы одну и ту же обязанность."
            findings.append(ReportFinding(
                label=label, state="mismatch" if confirmed else "needs_review", reason=reason, evidence=evidence,
            ))
    return links, findings, len(related)


def comparable_passages(files: list[ReportFile]) -> list[ReportLink]:
    # The index groups exact formulations that differ only in numbers. It never forms all PDF pairs.
    groups = defaultdict(lambda: defaultdict(dict))
    for file in files:
        document = file.document
        for page in document.ocr.pages:
            for index, fragment in enumerate(page.fragments):
                if not CONDITION.search(fragment.text):
                    continue
                window = [fragment] if VALUE.search(fragment.text) else page.fragments[index:index + 2]
                excerpt = make_excerpt(document, page.number, window)
                if PREPARATION_CUE.search(excerpt.quote) and PRIMARY_CUE.search(excerpt.quote):
                    continue
                numbers = tuple(VALUE.findall(excerpt.quote))
                key = normalize_title(VALUE.sub(" число ", excerpt.quote))
                if numbers and len(set(key.split()) - {"число"}) >= 6:
                    groups[key][document.entry.id].setdefault(numbers, excerpt)

    links = []
    for group in groups.values():
        versions = {}
        for by_value in group.values():
            if len(by_value) == 1:
                numbers, excerpt = next(iter(by_value.items()))
                versions.setdefault(numbers, excerpt)
        for first, second in pairwise(versions.values()):
            links.append(ReportLink(
                label="Пункты с похожей формулировкой",
                state="needs_review",
                reason="После исключения чисел формулировки совпадают. Проверьте, относятся ли пункты к одному условию.",
                evidence=[first, second],
            ))
    return links


def excerpt_id(version: str, item: Excerpt) -> str:
    return digest([version, item.document_id, item.page, item.quote])


def automatic_excerpts(files: list[ReportFile], links: list[ReportLink], version: str) -> list[ReviewExcerpt]:
    # Take a short source passage per document in input order before adding more mentions.
    by_document = defaultdict(dict)
    for link in links:
        for item in link.evidence:
            if len(item.quote) <= 750:
                by_document[item.document_id].setdefault(excerpt_id(version, item), item)
    for file in files:
        document = file.document
        document_id = document.entry.id
        if by_document[document_id]:
            continue
        for page in document.ocr.pages:
            fragments = [line for line in page.fragments if line.text.strip()][:3]
            if fragments:
                excerpt = make_excerpt(document, page.number, fragments)
                excerpt = excerpt.model_copy(update={"quote": excerpt.quote[:750]})
                by_document[document_id][excerpt_id(version, excerpt)] = excerpt
                break
    groups = [iter(group.items()) for group in by_document.values()]
    excerpts = []
    for group in groups:
        first = next(group, None)
        if first:
            excerpts.append(ReviewExcerpt(excerpt_id=first[0], evidence=first[1]))
        if len(excerpts) == 8:
            return excerpts
    for group in groups:
        for key, item in group:
            excerpts.append(ReviewExcerpt(excerpt_id=key, evidence=item))
            if len(excerpts) == 8:
                return excerpts
    return excerpts


def review_options(links: list[ReportLink], version: str) -> list[ReviewPair]:
    pairs = []
    seen = set()
    for link in links:
        if len(link.evidence) != 2:
            continue
        first, second = link.evidence
        if first.document_id == second.document_id and not link.appendix_candidate:
            continue
        if any(len(item.quote) > 1000 for item in (first, second)):
            continue
        ids = tuple(excerpt_id(version, item) for item in (first, second))
        key = frozenset(ids)
        if key in seen:
            continue
        seen.add(key)
        pairs.append(ReviewPair(label=link.label, excerpts=(
            ReviewExcerpt(excerpt_id=ids[0], evidence=first), ReviewExcerpt(excerpt_id=ids[1], evidence=second),
        )))
        if len(pairs) == 12:
            break
    return pairs


def build_package_report(documents: list[Document]) -> PackageReport:
    files = [inspect_file(document) for document in documents]
    version = digest([(file.coverage.document_id, file.version) for file in files])
    usable = [file for file in files if file.coverage.state != "not_checked"]
    links, findings, pairs = resolve_mentions(usable)
    deadline_links, deadline_findings, comparisons = deadline_results(usable, pairs)
    similar_links = comparable_passages(usable)
    findings.extend(deadline_findings)
    local_links = links + deadline_links + similar_links
    model_links = sorted(local_links, key=lambda link: not link.appendix_candidate)
    headings = [read_act_heading(file) for file in files]
    complete = all(file.coverage.state == "checked" for file in files)
    replaced_mentions = set()
    amended_acts = [
        amendment_link(amendment, headings, complete=complete)
        for file in usable for amendment in read_amendments(file, replaced_mentions)
    ]
    # Keep the original links for the comparison and model stages. Move only the direct citation in the report.
    report_links = amended_acts.copy()
    for link in local_links:
        if link.evidence and (source := link.evidence[0]).source_ids:
            if (source.document_id, source.source_ids[0], link.label) in replaced_mentions:
                continue
        report_links.append(link)
    return PackageReport(
        report_version=version, documents=[file.coverage for file in files],
        links=report_links, findings=findings, deadline_comparisons=comparisons,
        review_pairs=review_options(model_links, version),
        auto_excerpt_pool=automatic_excerpts(usable, local_links, version),
    )
