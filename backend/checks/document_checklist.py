import re
from bisect import bisect_right
from dataclasses import dataclass
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, Field

from ..core.document_search import DATE, SIGNATURE, Excerpt, document_date, make_excerpt
from ..core.library import Document
from ..core.ocr import Fragment
from .completeness import run_completeness
from .package_report import ACT_NUMBER, PACKAGE_REFERENCE, ReportFile, inspect_file, reference_key


class ChecklistRequest(BaseModel):
    document_ids: list[str] = Field(min_length=1)


class Basis(BaseModel):
    title: str
    url: str


CheckStatus = Literal["found", "verified", "candidate", "not_found", "needs_review", "mismatch"]


class CheckRow(BaseModel):
    id: str
    group: str
    title: str
    status: CheckStatus
    reason: str
    match_count: int = 0
    evidence: list[Excerpt] = Field(default_factory=list)
    basis_ids: tuple[str, ...] = ()


class DocumentChecklist(BaseModel):
    document_id: str
    title: str
    text_pages: int
    total_pages: int | None
    checks: list[CheckRow]


class ChecklistReport(BaseModel):
    documents: list[DocumentChecklist]
    bases: dict[str, Basis]


BASES = {
    "publication": Basis(title="Официальный интернет-портал правовой информации", url="https://publication.pravo.gov.ru/"),
    "dictionaries": Basis(title="Нормативные словари русского языка, ИРЯ РАН", url="https://ruslang.ru/normativnyje_slovari"),
    "personal_data": Basis(title="Федеральный закон № 152-ФЗ, статья 5", url="https://mintrud.gov.ru/docs/laws/130"),
}
LAW = "Правовые основания"
FORM = "Оформление и согласование"
LANGUAGE = "Качество текста"
CONTENT = "Согласованность содержания"
ACCESS = "Персональные данные и доступность файла"
TASK = "Исполнение поручений"
EXAMPLE_LIMIT = 4


@dataclass(frozen=True)
class Rule:
    id: str
    group: str
    title: str
    reason: str
    basis_ids: tuple[str, ...] = ()
    pattern: str = ""
    candidate: bool = False


AUTHORITY = r"(?:правительств|министерств|администраци|департамент|комитет|управлени|агентств|губернатор)\w*"
ACT_KIND = r"постановление|распоряжение|приказ|решение|указ|регламент|положение|письмо|инструкция|протокол|акт|закон"
HEADING = re.compile(rf"^(?:{ACT_KIND})[ \t]*$", re.I | re.M)
HEADER_ID = re.compile(
    rf"(?:от\s+)?(?P<date>{DATE.pattern})\s*(?:г(?:ода|\.)?\s*)?(?:№|[NН](?:[oо°])?)\s*{ACT_NUMBER}",
    re.I,
)
ISSUER = re.compile(rf"^{AUTHORITY}(?:[ \t]+[а-яё][\w-]*)+[ \t]*$", re.I | re.M)
TITLE = re.compile(r"^(?:о|об)\s+[а-яё][^\n]{6,}$", re.I | re.M)
LEGAL_BASIS = r"(?<!\w)(?:в соответствии с|на основании|руководствуясь)\s+(?:стать[её]й|пунктом|частью|подпунктом|(?:федеральным\s+)?законом|постановлением|уставом|положением)\b"
DELEGATION = rf"\b(?:полномочи\w*|компетенци\w*)[ \t]+{AUTHORITY}\b|\b{AUTHORITY}[ \t]+(?:вправе|уполномочен\w*)\b"
SIGN_MARK = rf"^(?:подпись[ \t]*[:\n]|документ\s+подписан\s+электронной\s+подписью\b)|{SIGNATURE.pattern.removeprefix('(?m)')}"
PII = (
    r"\b(?:снилс[ \t]*[:№]?[ \t]*\d{3}[- ]?\d{3}[- ]?\d{3}[ -]?\d{2}"
    r"|паспорт(?:а|ные\s+данные)?[ \t]*[:№]?[ \t]*(?:серия[ \t]*)?\d{2}[ \t]*\d{2}[ \t]*(?:номер[ \t]*|№[ \t]*)?\d{6}"
    r"|инн[ \t]*[:№]?[ \t]*\d{12}"
    r"|(?:адрес регистрации|место жительства)[ \t]*:[ \t]*\S[^\n]+)(?!\d)"
    r"|(?<!\w)[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}\b"
    r"|(?<!\w)(?:\+7|8)[ -]*\(?\d{3}\)?[ -]*\d{3}[ -]*\d{2}[ -]*\d{2}(?!\d)"
)

RULES = (
    Rule("1.5", LAW, "Актуальность нормативных актов",
         "Сверьте официальные публикации, последующие изменения и даты их вступления в силу на дату проверки.",
         ("publication",)),
    Rule("1.6", LAW, "Корректность ссылок на нормативные акты",
         "Сверьте вид акта, орган, дату, номер, статью или пункт с официальным текстом. Автопоиск выделяет ссылки с читаемыми реквизитами.",
         ("publication",)),
    Rule("1.8", LAW, "Наличие правового основания",
         "Сверьте, относится ли указанная норма к действию в документе и охватывает ли все необходимые основания.",
         ("publication",), LEGAL_BASIS),
    Rule("1.9", LAW, "Полномочия государственного органа",
         "Найдите норму, которая наделяет орган конкретным полномочием, и сверьте вид действия, адресата и пределы полномочия.",
         ("publication",), DELEGATION),
    Rule("2.3", FORM, "Обязательные реквизиты",
         "Сверьте реквизиты по ведомственному шаблону для этого вида документа."),
    Rule("2.9", FORM, "Наличие подписи",
         "Сверьте подпись по оригиналу. Для электронной подписи нужна проверка подписанного файла.",
         pattern=SIGN_MARK),
    Rule("2.11", FORM, "Согласования и визы",
         "Сопоставьте отметки с обязательным маршрутом согласования и журналом виз.",
         pattern=r"^(?:согласовано\b|лист\s+согласования\b|виза\s+согласования\b|визы\b)"),
    Rule("2.12", FORM, "Наличие и соответствие приложений",
         "Сверьте отсылки с заголовками приложений, включая номер и родительский раздел."),
    Rule("3.1", LANGUAGE, "Орфография",
         "OCR-поиск выделяет отдельные распространённые опечатки. Проверка по словарю запускается переключателем «Орфография» для страниц с надёжным текстовым слоем.",
         ("dictionaries",), r"\b(?:агенство|комисия|согласаван\w*|учереждени\w*|вообщем|будующий|следущий|здела\w*|прийд[её]т\w*)\b", True),
    Rule("3.2", LANGUAGE, "Пунктуация",
         "Сверьте пробелы и повторы знаков по оригиналу. Синтаксические запятые и оформление цитат требуют вычитки.",
         pattern=r"[а-яё][ \t]+[,;:!?]|[а-яё](?:,,|;;|!!|\?\?)", candidate=True),
    Rule("3.3", LANGUAGE, "Грамматика",
         "Сверьте падеж, согласование и управление в контексте. Автопоиск выделяет отдельные типовые ошибки.",
         pattern=r"\b(?:согласно\s+(?:приказа|постановления|закона|договора|распоряжения)|по\s+(?:окончанию|истечению|прибытию))\b", candidate=True),
    Rule("3.7", LANGUAGE, "Официально-деловой стиль",
         "Оцените нейтральность и однозначность формулировок. Автопоиск выделяет отдельные разговорные и эмоциональные выражения.",
         pattern=r"\b(?:вот\s+так|как[- ]нибудь|чуток|ребят[аы]|здорово\s+бы|ужасно\s+важн\w*|куча\s+(?:дел|бумаг|документов))\b", candidate=True),
    Rule("4", LANGUAGE, "Англицизмы и иностранные заимствования",
         "Сверьте уместность слова и словарную фиксацию. Совпадения могут включать названия, цитаты, термины и ошибки OCR.",
         ("dictionaries",), r"\b(?:дедлайн\w*|фидб[еэ]к\w*|брифинг\w*|воркшоп\w*|чек[- ]?лист\w*|кешб[еэ]к\w*|онбординг\w*|офлайн\w*|онлайн\w*|(?!(?-i:[IVXLCDM]+)\b)[A-Za-z]{3,})\b", True),
    Rule("5", LANGUAGE, "Канцеляризмы и качество официальной речи",
         "Оцените, можно ли упростить отмеченный оборот с сохранением юридического смысла.",
         pattern=r"\b(?:в\s+целях\s+осуществления|во\s+исполнение\s+вышеизложенного|имеет\s+место|произвести\s+проверку|данн\w*\s+настоящ\w*|в\s+части\s+касающейся)\b", candidate=True),
    Rule("5.9", LANGUAGE, "Повторение одинаковых смыслов",
         "Сопоставьте отмеченные фрагменты. Автопоиск выявляет дословные повторы предложений, близкие по смыслу формулировки оцениваются вручную.",
         candidate=True),
    Rule("6.1", CONTENT, "Логическая последовательность изложения",
         "Сверьте порядок положений и переходы между ними. Автопоиск выделяет пропуски и обратный порядок нумерации соседних пунктов одного подраздела.",
         candidate=True),
    Rule("6.3", CONTENT, "Противоречия между разделами",
         "Сверьте контекст обеих формулировок. Автопоиск сопоставляет одинаковые предложения с явным отрицанием и без него.",
         candidate=True),
    Rule("6.14", CONTENT, "Согласованность дат, сумм и чисел",
         "Проверьте, относятся ли разные значения в одинаковых формулировках к одному условию.",
         candidate=True),
    Rule("8.3", ACCESS, "Избыточные персональные данные",
         "Сверьте необходимость данных для цели документа. Автопоиск отмечает отдельные формы идентификаторов, адресов и контактов.",
         ("personal_data",), PII, True),
    Rule("9.17", ACCESS, "Доступность содержимого для обработки",
         "Проверяется наличие распознанного текста на физических страницах PDF."),
    Rule("10.2", TASK, "Что нужно сделать", "Сверьте, однозначно ли сформулировано действие и ожидаемый результат."),
    Rule("10.3", TASK, "Кто отвечает", "Сверьте, указано ли ответственное лицо или подразделение для каждого действия."),
    Rule("10.4", TASK, "К какому сроку", "Сверьте срок каждого поручения, единицу времени и событие, от которого он отсчитывается."),
)

DETECTORS = {rule.id: re.compile(rule.pattern, re.M | re.I) for rule in RULES if rule.pattern}
WEB_ADDRESS = re.compile(r"(?:https?://|www\.)\S+|\b[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}\b", re.I)
OCR_PAGE_HEADER = re.compile(
    r"^(?:документ предоставлен консультантплюс|дата сохранения:|консультантплюс\b|"
    r"над[её]жная правовая поддержка\b|www\.consultant\.ru\b)", re.I,
)
PUBLISHER_CITATION = re.compile(r"^\d{2}\.\d{2}\.\d{4}\s+(?:N|№)\s*\d", re.I)
POINT = re.compile(r"^(?P<number>\d{1,4}(?:\.\d{1,4})+)[.)]?[ \t]+(?=[а-яё])", re.I)
LIST_LABEL = re.compile(r"^(?:\d+[.)]|\d+(?:\.\d+)+[.)]?)[ \t]+")
SENTENCE_BREAK = re.compile(r"(?<=[.!?;])[ \t]+(?=[А-ЯЁ«])")
WORD = re.compile(r"\b\w+\b")
NEGATION = re.compile(r"\bне\s+")
MEASURE = re.compile(
    rf"(?P<date>{DATE.pattern})|(?<![\w.,])(?P<number>\d+(?:[.,]\d+)?)(?![\w.,]\d)"
    r"(?P<unit>\s*(?:%|руб(?:л(?:ей|я|ь))?\.?|тыс\.\s*руб\.?|календарн\w*\s+дн\w*|рабоч\w*\s+дн\w*|ед(?:иниц\w*)?\.?)(?!\w))?(?!\w)",
    re.I,
)
ACTION = r"(?:подготовить|представить|предоставить|направить|обеспечить|организовать|провести|разработать|утвердить|исполнить|выполнить|проверить|опубликовать|согласовать|доложить|назначить|передать)"
ACTOR = (
    r"(?:(?:ответственн\w*\s+)?(?:исполнител|сотрудник|специалист|секретар|руководител|"
    r"отдел|управлени|департамент|министр|директор|комисси|служб)\w*)(?:[ \t]+[а-яё-]+){0,6}?"
)
TASK_CLAUSE = re.compile(
    rf"^(?:(?P<actor>{ACTOR})[ \t]+)?(?:(?:обязан[аы]?|долж(?:ен|на|ны)|необходимо)[ \t]+)?{ACTION}\b[ \t]+\S.*$",
    re.I,
)
TASK_LABELS = re.compile(
    r"^Поручение[ \t]*:[ \t]*\S[^\n]*(?:\n(?:Ответственный|Исполнитель)[ \t]*:[ \t]*(?P<actor>\S[^\n]*))?"
    r"(?:\nСрок(?: исполнения)?[ \t]*:[ \t]*(?P<deadline>\S[^\n]*))?", re.I | re.M,
)
TASK_DEADLINE = re.compile(
    rf"\b(?:до|к|не\s+позднее)\s+(?P<date>{DATE.pattern})|"
    r"\b(?:в\s+течение|в\s+срок|не\s+позднее\s+чем\s+через)\s+"
    r"(?:[1-9]\d*|одного|двух|тр[её]х|пяти|десяти|тридцати)\s+(?:(?:рабочих|календарных)\s+)?"
    r"(?:дней|дня|день|часов|часа|месяцев|месяца)\b", re.I,
)
PLAIN_NUMBER_SIGN = re.compile(r"\b[NН](?=[ \t]*\d)", re.I)


@dataclass(frozen=True)
class TextPage:
    number: int
    fragments: list[Fragment]
    text: str
    offsets: list[int]

    def excerpt(self, document: Document, start: int, end: int) -> Excerpt:
        first = bisect_right(self.offsets, start) - 1
        last = bisect_right(self.offsets, end - 1)
        return make_excerpt(document, self.number, self.fragments[first:last])


@dataclass
class Signals:
    count: int
    evidence: list[Excerpt]
    reason: str = ""
    status: CheckStatus | None = None


def read_pages(file: ReportFile) -> list[TextPage]:
    if file.coverage.state == "not_checked" or file.document.ocr is None:
        return []
    pages = []
    for page in sorted(file.document.ocr.pages, key=lambda page: page.number):
        fragments = sorted((f for f in page.fragments if f.text.strip()), key=lambda f: f.line)
        if (
            len(fragments) >= 5
            and PUBLISHER_CITATION.match(fragments[1].text.strip())
            and fragments[2].text.lstrip().casefold().startswith("(ред.")
            and fragments[3].text.rstrip().endswith("...")
            and any("документ предоставлен консультантплюс" in f.text.casefold() for f in fragments[4:9])
        ):
            fragments = fragments[4:]
        fragments = [f for f in fragments if not OCR_PAGE_HEADER.match(f.text.strip())]
        lines, offsets = [], []
        offset = 0
        for fragment in fragments:
            line = " ".join(fragment.text.split())
            lines.append(line)
            offsets.append(offset)
            offset += len(line) + 1
        if lines:
            pages.append(TextPage(page.number, fragments, "\n".join(lines), offsets))
    return pages


def scan(rule: Rule, document: Document, pages: list[TextPage]) -> Signals:
    detector = DETECTORS[rule.id]
    result = Signals(0, [])
    for page in pages:
        text = page.text
        if rule.id == "4":
            text = WEB_ADDRESS.sub(lambda match: " " * len(match[0]), text)
        for match in detector.finditer(text):
            result.count += 1
            if len(result.evidence) >= EXAMPLE_LIMIT:
                continue
            example = page.excerpt(document, *match.span())
            if rule.id == "8.3":
                example.quote = "[Совпадение скрыто. Сведения доступны на странице PDF.]"
            if all(item.fragment_id != example.fragment_id for item in result.evidence):
                result.evidence.append(example)
    return result


def requisites(document: Document, pages: list[TextPage]) -> Signals:
    page = next((page for page in pages if page.number == 1), None)
    if page is None:
        return Signals(0, [])
    opening = "\n".join(page.text.splitlines()[:15])
    heading = HEADING.search(opening)
    identity = None
    if heading:
        following = list(re.finditer(r"\n[^\n]+", opening[heading.end():]))
        for line in following[:2]:
            start = heading.end() + line.start() + 1
            end = heading.end() + line.end()
            match = HEADER_ID.fullmatch(opening, start, end)
            if match is not None and document_date(match["date"]):
                identity = match
                break
    names = ("орган", "вид документа", "дата и номер", "заголовок")
    matches = (ISSUER.search(opening), heading, identity, TITLE.search(opening))
    found = [name for name, match in zip(names, matches) if match]
    missing = [name for name, match in zip(names, matches) if not match]
    reason = "В шапке распознаны: " + ", ".join(found) + "." if found else "В шапке не распознаны проверяемые признаки."
    if missing:
        reason += " Проверьте по оригиналу: " + ", ".join(missing) + "."
    evidence = [page.excerpt(document, *match.span()) for match in matches if match]
    return Signals(len(found), evidence, reason, "needs_review" if missing else "found")


def legal_references(document: Document, pages: list[TextPage]) -> Signals:
    result = Signals(0, [])
    for page in pages:
        # Use the same recognition of act numbers as the package report.
        text = PLAIN_NUMBER_SIGN.sub("№", page.text.replace("\n", " "))
        for match in PACKAGE_REFERENCE.finditer(text):
            line_end = page.text.find("\n", match.end())
            limit = len(text) if line_end == -1 else line_end
            if reference_key(match) is None or re.match(r"[ \t]+\d", text[match.end():limit]):
                continue
            if page.number == 1:
                line_index = bisect_right(page.offsets, match.start()) - 1
                line = page.fragments[line_index].text.strip()
                if line_index < 8 and HEADING.fullmatch(line):
                    continue
            result.count += 1
            if len(result.evidence) < EXAMPLE_LIMIT:
                result.evidence.append(page.excerpt(document, *match.span()))
    return result


def appendix_signals(document: Document) -> Signals:
    rows = run_completeness(document)
    evidence = {}
    counts = dict.fromkeys(("pass", "mismatch", "needs_review"), 0)
    for row in rows:
        counts[row.status if row.status in counts else "needs_review"] += 1
        for item in row.evidence:
            _, _, page = (item.pdf_url or "").partition("#page=")
            if page.isdecimal():
                evidence.setdefault(item.fragment_id, Excerpt(
                    document_id=document.entry.id, title=document.entry.title, page=int(page),
                    fragment_id=item.fragment_id, quote=item.quote, pdf_url=item.pdf_url,
                    source_ids=(item.fragment_id,),
                ))
    status = "mismatch" if counts["mismatch"] else "needs_review" if counts["needs_review"] else "verified"
    relevant = {"mismatch": "mismatch", "needs_review": "needs_review", "verified": "pass"}[status]
    example = next((row for row in rows if row.status == relevant), rows[0])
    reason = f"Совпали: {counts['pass']}. Расхождения: {counts['mismatch']}. Требуют сверки: {counts['needs_review']}. "
    reason += f"{example.expected_appendix}. {example.reason}" if example.expected_appendix else example.reason
    prioritized = {item.fragment_id: evidence[item.fragment_id] for item in example.evidence if item.fragment_id in evidence}
    prioritized.update(evidence)
    count = sum(any(item.side == "reference" for item in row.evidence) for row in rows)
    return Signals(count, list(prioritized.values())[:EXAMPLE_LIMIT], reason, status)


def comparable_statement(text: str) -> str:
    return " ".join(WORD.findall(text.casefold().replace("ё", "е")))


def measure_value(match: re.Match) -> tuple[str, str | Decimal] | None:
    if match["date"]:
        value = document_date(match["date"])
        return ("дата", value.isoformat()) if value else None
    unit = (match["unit"] or "").strip().casefold()
    if unit.startswith(("руб", "тыс", "ед", "рабоч", "календарн")):
        unit = unit.split()[0].rstrip(".")[:3]
    return unit, Decimal(match["number"].replace(",", "."))


def paired_candidates(document: Document, pages: list[TextPage]) -> dict[str, Signals]:
    results = {id: Signals(0, []) for id in ("5.9", "6.1", "6.3", "6.14")}
    seen = {id: {} for id in ("5.9", "6.3", "6.14")}

    def store(id, key, value, excerpt):
        previous = seen[id].get(key)
        if previous is None:
            seen[id][key] = value, excerpt
        elif previous[0] != value or id == "5.9":
            record(id, previous[1], excerpt)

    def record(id, first, second):
        if first.fragment_id == second.fragment_id and first.quote == second.quote:
            return
        result = results[id]
        result.count += 1
        if len(result.evidence) < EXAMPLE_LIMIT:
            result.evidence.extend((first, second))

    previous_point = None
    for page in pages:
        for offset, line in zip(page.offsets, page.text.splitlines()):
            if point := POINT.match(line):
                number = tuple(map(int, point["number"].split(".")))
                excerpt = page.excerpt(document, offset, offset + len(line))
                if previous_point:
                    old, source = previous_point
                    if old[:-1] == number[:-1] and number[-1] != old[-1] + 1:
                        record("6.1", source, excerpt)
                previous_point = number, excerpt
            elif re.match(r"^(?:раздел|глава|приложение)\b", line, re.I):
                previous_point = None
            body = LIST_LABEL.sub("", line)
            for sentence in SENTENCE_BREAK.split(body):
                normalized = comparable_statement(sentence)
                word_count = len(normalized.split())
                if word_count < 4 or sentence[-1:] not in ".!?;":
                    continue
                excerpt = page.excerpt(document, offset, offset + len(line))
                excerpt.quote = sentence.strip() if sentence.strip() in excerpt.quote else excerpt.quote
                if word_count >= 8:
                    store("5.9", normalized, None, excerpt)
                negatives = len(NEGATION.findall(normalized))
                if negatives <= 1:
                    store("6.3", NEGATION.sub("", normalized), negatives, excerpt)
                measures = list(MEASURE.finditer(sentence))
                if len(measures) == 1 and (value := measure_value(measures[0])) is not None:
                    match = measures[0]
                    key = (comparable_statement(sentence[:match.start()]),
                           comparable_statement(sentence[match.end():]), value[0])
                    store("6.14", key, value[1], excerpt)
    return results


def task_signals(document: Document, pages: list[TextPage]) -> dict[str, Signals]:
    actions, actors, deadlines = (Signals(0, []) for _ in range(3))
    missing_actors, missing_deadlines = [], []

    def add(result, evidence):
        result.count += 1
        if len(result.evidence) < EXAMPLE_LIMIT:
            result.evidence.append(evidence)

    def record(excerpt, actor, deadline):
        add(actions, excerpt)
        if actor:
            add(actors, excerpt)
        elif len(missing_actors) < EXAMPLE_LIMIT:
            missing_actors.append(excerpt)
        if deadline:
            add(deadlines, excerpt)
        elif len(missing_deadlines) < EXAMPLE_LIMIT:
            missing_deadlines.append(excerpt)

    for page in pages:
        for task in TASK_LABELS.finditer(page.text):
            record(page.excerpt(document, *task.span()), task["actor"], task["deadline"])
        for offset, line in zip(page.offsets, page.text.splitlines()):
            if (task := TASK_CLAUSE.fullmatch(LIST_LABEL.sub("", line))) is None:
                continue
            excerpt = page.excerpt(document, offset, offset + len(line))
            deadline = TASK_DEADLINE.search(task[0])
            record(excerpt, task["actor"], deadline and (not deadline["date"] or document_date(deadline["date"])))

    for result, missing, label in ((actors, missing_actors, "исполнитель"), (deadlines, missing_deadlines, "срок")):
        if missing:
            result.status = "needs_review"
            result.reason = f"Распознан {label} для {result.count} из {actions.count} найденных поручений."
            result.evidence = (missing + result.evidence)[:EXAMPLE_LIMIT]
    return {"10.2": actions, "10.3": actors, "10.4": deadlines}


def check_row(rule: Rule, signal: Signals, issue: str) -> CheckRow:
    reason = " ".join(part for part in (issue, signal.reason, rule.reason) if part)
    if issue:
        status = "needs_review"
    elif signal.status:
        status = signal.status
    elif signal.count:
        status = "candidate" if rule.candidate else "found"
    else:
        status = "not_found" if rule.candidate else "needs_review"
        reason = "Автопоиск не нашёл совпадений по поддержанным признакам. " + reason
    return CheckRow(id=rule.id, group=rule.group, title=rule.title, status=status,
                    reason=reason, match_count=signal.count, evidence=signal.evidence, basis_ids=rule.basis_ids)


def build_document_checklist(documents: list[Document]) -> ChecklistReport:
    results = []
    for document in documents:
        file = inspect_file(document)
        pages = read_pages(file)
        coverage = file.coverage
        issue = coverage.reason if coverage.state != "checked" else ""
        if coverage.state != "not_checked" and coverage.text_pages != len(pages):
            missing = sorted(set(range(1, coverage.total_pages + 1)) - {page.number for page in pages})
            issue = "Нет пригодного OCR-текста на страницах " + ", ".join(map(str, missing)) + "."
        references = legal_references(document, pages)
        appendices = appendix_signals(document) if pages else Signals(0, [])
        if issue:
            appendices.reason = ""
        signals = {
            "1.5": Signals(references.count, references.evidence, status="needs_review"),
            "1.6": references,
            "2.3": requisites(document, pages),
            "2.12": appendices,
            "9.17": Signals(0, [], "На каждой странице есть OCR-текст." if not issue else "", "verified"),
            **paired_candidates(document, pages),
            **task_signals(document, pages),
        }
        for rule in RULES:
            if rule.id in DETECTORS:
                signals[rule.id] = scan(rule, document, pages)
        checks = [check_row(rule, signals[rule.id], issue) for rule in RULES]
        results.append(DocumentChecklist(document_id=document.entry.id, title=document.entry.title,
                                        text_pages=len(pages), total_pages=coverage.total_pages, checks=checks))
    return ChecklistReport(documents=results, bases=BASES)
