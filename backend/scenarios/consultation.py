import re
from collections import defaultdict
from urllib.parse import quote, urlsplit

from .. import deepseek
from .handlers import MODEL_ERRORS
from .models import AIUse, WebSource
from .rendering import markdown_link, safe

PUBLIC_URL = re.compile(r"https?://[^\s<>]+", re.I)
READ_PAGE = re.compile(r"прочитай|открой|перескажи|кратко изложи|что (?:написано|сказано)|\bread\b|summari[sz]e", re.I)
VERSION_QUESTION = re.compile(
    r"редакци\w*|действует ли|(?:действу\w*|актуальн\w*)\s+(?:закон|акт|постановлени|приказ|норм)\w*|"
    r"вступил\w* в силу|утратил\w* силу|\bin force\b|\b(?:current|latest|effective) (?:version|law|regulation)\b",
    re.I,
)


def valid_web_url(url):
    if not isinstance(url, str) or re.search(r"[\\\s<>\x00-\x1f\x7f]", url):
        return False
    try:
        parts = urlsplit(url)
        return bool(parts.scheme in ("https", "http") and parts.hostname and not parts.username and not parts.password)
    except ValueError:
        return False


def annotated_answer(content, annotations):
    if not isinstance(content, str) or not content.strip() or not isinstance(annotations, list):
        return "", []
    sources = {}
    links = defaultdict(dict)
    ranges = []
    for annotation in annotations:
        if not isinstance(annotation, dict) or annotation.get("type") != "url_citation":
            continue
        citation = annotation.get("url_citation")
        if not isinstance(citation, dict):
            continue
        url = citation.get("url")
        start, end = citation.get("start_index"), citation.get("end_index")
        if not valid_web_url(url) or type(start) is not int or type(end) is not int:
            continue
        if not 0 <= start < end <= len(content) or not content[start:end].strip():
            continue
        title = citation.get("title")
        if url not in sources:
            sources[url] = WebSource(
                id=f"web-{len(sources) + 1}", title=title.strip() if isinstance(title, str) and title.strip() else url,
                url=url,
            )
        links[end][url] = sources[url]
        ranges.append((start, end))
    if not sources:
        return "", []

    # Offsets refer to untouched provider text in Unicode code points. Escape only after slicing.
    result = []
    previous = 0
    for end, references in sorted(links.items()):
        result.append(safe_prose(content[previous:end]))
        result.append(" " + " ".join(
            markdown_link(source.title, quote(source.url, safe=":/?#[]@!$&\\'()*+,;=%-._~"))
            for source in references.values()
        ))
        previous = end
    result.append(safe_prose(content[previous:]))
    answer = "".join(result).strip()
    if has_uncited_text(content, ranges):
        answer += "\n\nТезисы без ссылки не подтверждены веб-источниками."
    return answer, list(sources.values())


def has_uncited_text(content, ranges):
    end = 0
    for start, next_end in sorted(ranges):
        if re.search(r"\w", content[end:start]):
            return True
        end = max(end, next_end)
    return bool(re.search(r"\w", content[end:]))


def safe_prose(value):
    # Keep paragraph and word boundaries when an annotation ends in the middle of prose.
    return "\n".join(
        (" " if line and line[0].isspace() else "") + safe(line)
        + (" " if line.strip() and line[-1].isspace() else "")
        for line in value.split("\n")
    )


def web_consultation(context, output):
    if not context.permissions.allow_web:
        return
    if context.mentioned_ids or not context.public_query or "@" in context.public_query:
        output.web_status = "not_used"
        return
    if context.permissions.allow_model and context.permissions.excerpt_ids and not output.needs_web:
        output.web_status = "not_used"
        return
    if not deepseek.live_available():
        output.web_status = "unavailable"
        return

    current_version = bool(VERSION_QUESTION.search(context.public_query))
    # With high thinking, declaring search takes precedence over URL reading in DeepSeek.
    public_query = context.public_query
    read_url = not current_version and bool(
        PUBLIC_URL.fullmatch(public_query) or (PUBLIC_URL.search(public_query) and READ_PAGE.search(public_query))
    )
    try:
        automatic = context.permissions.allow_model and not context.attached_ids
        reply = deepseek.request_web(public_query, read_url=read_url, automatic=automatic)
    except MODEL_ERRORS:
        output.web_status = "unavailable"
        if not output.ai or output.ai.state != "completed":
            output.ai = AIUse(operation=output.operation, state="failed", requests_attempted=1)
        return
    if not reply["used"]:
        output.web_status = "unavailable" if reply["failed"] else "not_used"
        content = reply["content"]
        if (not context.attached_ids and context.permissions.allow_model and not reply["failed"]
                and isinstance(content, str) and content.strip()):
            output.summary = "Ответ DeepSeek без проверки по источникам."
            output.add("potential", "Вывод DeepSeek", content.strip()[:4000], code="ai_search")
            output.ai = AIUse(operation=output.operation, state="completed", requests_attempted=1, requests_succeeded=1)
        return

    answer, sources = annotated_answer(reply["content"], reply["annotations"])
    if not sources:
        output.web_status = "no_sources"
        return
    output.web_status = "cited"
    output.web_markdown = answer
    if current_version:
        output.web_markdown += (
            "\n\nАктуальность редакции отдельно не подтверждена. "
            "Официальная публикация сама по себе не устанавливает, действует ли эта редакция на дату вопроса."
        )
    output.web_sources = sources
    if not output.ai or output.ai.state != "completed":
        output.ai = AIUse(operation=output.operation, state="completed", requests_attempted=1, requests_succeeded=1)
