import re
from collections import defaultdict

from .catalog import CATEGORIES, TOPICS
from .change_impact import ROLE_LABELS
from .models import AttachMissing, Result, Source

STATUS = {
    "confirmed": "Подтверждено", "potential": "Потенциальное несоответствие", "not_found": "Не найдено",
    "needs_review": "Требуется ручная сверка", "not_checked": "Не проверено", "unavailable": "Операция недоступна",
}
STATUS_BY_CODE = {
    "confirmed_missing_appendix": "Подтверждено отсутствие приложения",
    "package_document_not_attached": "Документ не приложен",
}
MARKDOWN_PUNCTUATION = re.compile(r"[!\x22#$%&'()*+,\-./:;<=>?@\[\\\]^_`{|}~]")


UNTRUSTED_LINK = re.compile(r"(?:https?://|www\.)\S+|[\w.+-]+@[\w.-]+", re.I)


def escape_punctuation(text: str) -> str:
    return MARKDOWN_PUNCTUATION.sub(lambda match: f"&#{ord(match[0])};", text)


def safe(text: str) -> str:
    line = " ".join(text.split())
    parts = []
    end = 0
    for match in UNTRUSTED_LINK.finditer(line):
        parts.append(escape_punctuation(line[end:match.start()]))
        token = match[0]
        # GFM detects autolinks after CommonMark decodes entities. Code spans preserve them as literal text.
        fence = "`" * (1 + max(map(len, re.findall(r"`+", token)), default=0))
        parts.append(f"{fence} {token} {fence}")
        end = match.end()
    parts.append(escape_punctuation(line[end:]))
    return "".join(parts)


def location(source: Source):
    loc = source.location
    if loc.kind == "pdf":
        return f"стр. {loc.page}"
    if loc.kind == "docx":
        path = ".".join(str(part) for part in loc.block_path)
        element = {"paragraph": "абзац", "heading": "заголовок", "table_cell": "ячейка таблицы"}[loc.element]
        return f"раздел {loc.section}, {element} {path}"
    if loc.kind in ("text", "image"):
        address = f"строка {loc.line}" + (f", позиция {loc.column}" if loc.column > 1 else "")
        if loc.kind == "image":
            engine = "DeepSeek" if loc.engine == "deepseek" else "Windows"
            return f"OCR {engine}, {address}"
        return address
    return f"{loc.sheet}!{loc.cell}"


def source_lines(sources: list[Source], labels=None) -> list[str]:
    lines = []
    for index, source in enumerate(sources, 1):
        prefix = f"{labels[source.document_id]} · " if labels else ""
        label = f"{safe(prefix + source.title)} · {safe(location(source))}"
        # Document text never becomes a link target. URLs are generated on the server.
        lines.append(f"{index}. [{label}]({source.original_url}) — {safe(source.quote)}")
    return lines


def markdown_link(label: str, url: str) -> str:
    return f"[{safe(label)}](<{url}>)"


def file_link(source: Source) -> str:
    return markdown_link(f"{source.title} · {location(source)}", source.original_url)


WEB_NOTES = {
    "off": "Интернет-поиск выключен.",
    "not_used": "Интернет-поиск не использован.",
    "unavailable": "Интернет-поиск недоступен. Веб-источники не проверены.",
    "no_sources": "Веб-инструмент сработал, но не вернул пригодных ссылок для ответа.",
}


def consultation_markdown(result: Result, consultation_rows) -> str:
    operation = next(item for item in result.operations if item.operation == "consultation")
    sources = {source.id: source for source in result.sources}
    lines = []
    if result.document_ids:
        lines.extend(["### По файлам", safe(operation.summary)])
        for item in consultation_rows:
            references = [sources[key] for key in item.source_ids if key in sources]
            if item.detail:
                links = " ".join(file_link(source) for source in references)
                lines.append(f"- {safe(item.detail)} {links}".rstrip())
            else:
                lines.extend(f"- {safe(source.quote)} {file_link(source)}" for source in references[:5])
        lines.extend(safe(issue.message) for issue in (*result.limitations, *result.errors)
                     if issue.operation == "consultation")
    if result.web_status == "cited":
        lines.extend(["### По интернет-источникам", result.markdown])
    else:
        if not result.document_ids and result.web_status in ("off", "not_used"):
            lines.append(safe(operation.summary))
            lines.extend(safe(item.detail) for item in consultation_rows if item.code == "ai_search")
        lines.append(WEB_NOTES[result.web_status])
    return "\n\n".join(lines)


def markdown(result: Result) -> str:
    if result.scenario_id == "change_impact" and result.findings:
        finding = result.findings[0]
        lines = [safe(finding.title)]
        if finding.detail:
            lines.extend(["", safe(finding.detail)])
        if result.sources:
            labels = dict(zip(result.document_ids, ROLE_LABELS))
            lines.extend(["", "### Источники", "", *source_lines(result.sources, labels)])
        lines.extend(safe(issue.message) for issue in (*result.limitations, *result.errors))
        return "\n".join(lines)

    consultation = any(item.operation == "consultation" for item in result.operations)
    consultation_text = ""
    if consultation:
        consultation_text = consultation_markdown(
            result, [item for item in result.findings if item.operation == "consultation"],
        )
        if len(result.operations) == 1:
            return consultation_text
    findings = [item for item in result.findings if item.operation != "consultation"]
    lines = ["## Итог", safe(result.summary)]
    lines.extend(f"- {safe(item.summary)}" for item in result.operations if item.operation != "consultation")
    tasks = [action.label for action in result.actions if isinstance(action, AttachMissing)]
    tasks.extend(item.detail or item.title for item in findings if item.status == "needs_review")
    if tasks:
        lines.extend(["", "## Что необходимо сделать", *(f"- [ ] {safe(task)}" for task in dict.fromkeys(tasks))])
    source_map = {source.id: source for source in result.sources}
    numbers = {source.id: index for index, source in enumerate(result.sources, 1)}
    for item in findings:
        if item.code == "ai_summary":
            refs = " ".join(file_link(source_map[key]) for key in item.source_ids if key in source_map)
            lines.extend(["", "## Смысловая сводка DeepSeek", safe(item.detail) + (f" {refs}" if refs else "")])
        elif item.code == "ai_task_table":
            lines.extend(["", "## Таблица поручений DeepSeek", "", item.detail])
    groups = [
        ("Замечания и несоответствия", {"potential", "not_found", "needs_review"}),
        ("Подтверждённые сведения", {"confirmed"}),
        ("Непроверенные области и ограничения", {"not_checked", "unavailable"}),
    ]
    for title, statuses in groups:
        rows = [item for item in findings if item.status in statuses and item.code not in ("ai_summary", "ai_task_table")]
        show_coverage = "unavailable" in statuses
        if not rows and not (show_coverage and (result.limitations or result.errors or result.coverage)):
            continue
        lines += ["", f"## {title}"]
        for item in rows:
            topic = TOPICS.get(item.topic) or CATEGORIES.get(item.category)
            refs = " ".join(
                file_link(source_map[key]) if item.operation in ("search", "summary", "full_ai") else f"[{numbers[key]}]"
                for key in item.source_ids if key in source_map
            )
            label = f"{topic}. {item.title}" if topic else item.title
            lines.append(f"- **{STATUS_BY_CODE.get(item.code, STATUS[item.status])}** · {safe(label)}"
                         + (f" — {safe(item.detail)}" if item.detail and item.detail != label else "")
                         + (f" {refs}" if refs else ""))
        if show_coverage:
            lines.extend(f"- {safe(issue.message)}" for issue in (*result.limitations, *result.errors))
            for operation in result.coverage:
                if operation.blocks_total is not None:
                    progress = f"Блоков обработано {operation.blocks_processed} из {operation.blocks_total}."
                    if operation.cross_groups_total:
                        progress += (f" Межблочных групп сверено {operation.cross_groups_processed}"
                                     f" из {operation.cross_groups_total}.")
                    lines.append(f"- {safe(progress)}")
                    for block in operation.skipped_blocks[:12]:
                        phase = "Блок документа" if block.phase == "document" else "Межблочная группа"
                        lines.append(f"- {phase} {block.index}. {safe(block.reason)}")
                    if len(operation.skipped_blocks) > 12:
                        lines.append(f"- Прочие пропущенные блоки указаны в данных охвата ({len(operation.skipped_blocks) - 12}).")
                for doc in operation.documents:
                    details = [doc.reason] if doc.reason else []
                    if doc.total_pages is not None and doc.fully_processed_pages is not None:
                        details.append(f"Страниц полностью обработано {doc.fully_processed_pages} из {doc.total_pages}, "
                                       f"частично {doc.partially_processed_pages or 0}.")
                    groups = defaultdict(list)
                    for page in doc.skipped_pages:
                        groups[page.reason].append(page.page)
                    for reason, pages in groups.items():
                        visible = ", ".join(map(str, pages[:20]))
                        extra = f" и ещё {len(pages) - 20}" if len(pages) > 20 else ""
                        details.append(f"Страницы {visible}{extra}. {reason}")
                    if details:
                        lines.append(f"- {safe(doc.document_id)} · {safe(' '.join(details))}")
    if source_map:
        lines.extend(["", "## Источники"])
        lines.extend(source_lines(result.sources))
    text = "\n\n".join(lines[:2]) + ("\n" + "\n".join(lines[2:]) if len(lines) > 2 else "")
    return f"{consultation_text}\n\n{text}" if consultation_text else text
