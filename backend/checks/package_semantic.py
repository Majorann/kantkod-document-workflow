import os
from typing import Literal

from pydantic import BaseModel, Field

from .. import deepseek
from .package_report import ModelStage, PackageReport, ReportConsent, ReportFinding, ReportLink


class SuggestedPair(BaseModel):
    left_id: str
    right_id: str | None = None
    kind: Literal["related", "possible_mismatch", "reference"]
    reason: str = Field(min_length=1, max_length=400)


class SemanticSuggestions(BaseModel):
    suggestions: list[SuggestedPair] = Field(max_length=12)


INSTRUCTIONS = (
    "Ищи в выдержках явные ссылки на документы или приложения. Для явно названной ссылки укажи kind reference, "
    "left_id выдержки со ссылкой и right_id null. В reason укажи реквизиты или название из самой выдержки. "
    "Сопоставляй только пары ID из related_fragment_pairs. Если две выдержки из одного файла показывают "
    "отсылку и заголовок одного приложения, укажи related с обоими ID. "
    "Для kind reference всегда right_id:null. При наличии пары ID используй только related или possible_mismatch. "
    "Для общей обязанности между файлами используй "
    "kind related, для возможного расхождения — possible_mismatch. Для них нужны оба ID. "
    "Учитывай действие, предмет, условия и единицы. Не выводи отсутствие по неполным выдержкам. "
    "Верни JSON {\"suggestions\":[{\"left_id\":\"ID\",\"right_id\":null,"
    "\"kind\":\"reference\",\"reason\":\"видимые реквизиты ссылки\"}]}. "
    "Если оснований нет, верни {\"suggestions\":[]}."
)


def model_auto_enabled() -> bool:
    return os.getenv("DEEPSEEK_MODE") == "live" and os.getenv("DEEPSEEK_DATA_TRANSFER_APPROVED") == "true"


def model_excerpts(report: PackageReport, consent: ReportConsent | None):
    excerpts = {}
    allowed_pairs = {}
    approved = frozenset(consent.excerpt_ids) if consent else frozenset()
    for pair in report.review_pairs:
        first, second = pair.excerpts
        ids = {first.excerpt_id, second.excerpt_id}
        if consent is not None and not ids <= approved:
            continue
        if consent is None and len(excerpts.keys() | ids) > 4:
            continue
        excerpts[first.excerpt_id] = first.evidence
        excerpts[second.excerpt_id] = second.evidence
        allowed_pairs[frozenset(ids)] = pair.label

    if consent is None:
        for item in report.auto_excerpt_pool:
            if len(excerpts) == 8:
                break
            excerpts.setdefault(item.excerpt_id, item.evidence)
    return excerpts, allowed_pairs


def add_semantic_stage(report: PackageReport, *, version: str | None, consent: ReportConsent | None = None) -> None:
    def unavailable(reason: str) -> None:
        report.deepseek = ModelStage(state="unavailable", reason=reason)

    if version != report.report_version:
        unavailable("PDF или OCR изменились. Смысловой анализ этого снимка прекращён.")
        return

    excerpts, allowed_pairs = model_excerpts(report, consent)
    if consent is not None and (len(excerpts) != len(consent.excerpt_ids) or excerpts.keys() != set(consent.excerpt_ids)):
        unavailable("Для отправки нужны обе выдержки каждой выбранной связи из текущего отчёта.")
        return
    if not excerpts:
        unavailable("В этом комплекте нет читаемых выдержек для DeepSeek.")
        return
    if not model_auto_enabled():
        unavailable("Живой вызов DeepSeek отключён в настройках запуска.")
        return
    if not os.getenv("DEEPSEEK_API_KEY", "").strip():
        unavailable("Ключ DeepSeek не задан в окружении API.")
        return

    try:
        response = deepseek.request_json(
            [
                deepseek.Fragment(fragment_id=excerpt_id, document_id=excerpt.document_id,
                                  page=excerpt.page, text=excerpt.quote)
                for excerpt_id, excerpt in excerpts.items()
            ],
            instructions=INSTRUCTIONS,
            approved_fragment_ids=frozenset(excerpts),
            related_fragment_pairs=tuple(tuple(sorted(pair)) for pair in allowed_pairs),
            max_tokens=1600,
        )
        if response.mock:
            unavailable("Живой вызов DeepSeek отключён в настройках запуска.")
            return
        suggestions = SemanticSuggestions.model_validate(response.data).suggestions
    except deepseek.ModelUnavailable as error:
        reasons = {
            401: "DeepSeek отклонил API-ключ.",
            402: "DeepSeek отклонил запрос из-за недостаточного баланса.",
            403: "Нет доступа к модели DeepSeek.",
            429: "DeepSeek ограничил частоту запросов. Повторите позже.",
        }
        unavailable(reasons.get(error.status_code, "Не удалось связаться с DeepSeek."))
        return
    except (deepseek.IncompleteModelResponse, PermissionError, ValueError):
        unavailable("DeepSeek не вернул пригодный ответ для отправленных выдержек.")
        return

    seen = set()
    for item in suggestions:
        if not item.reason.strip():
            unavailable("DeepSeek вернул вывод без основания в выдержках.")
            return
        if item.kind == "reference":
            valid = item.left_id in excerpts and item.right_id is None
        else:
            valid = frozenset((item.left_id, item.right_id)) in allowed_pairs
        if not valid:
            unavailable("DeepSeek вернул вывод без проверяемой ссылки на отправленные выдержки.")
            return

    for item in suggestions:
        key = frozenset((item.left_id, item.right_id))
        if (key, item.kind, item.reason) in seen:
            continue
        seen.add((key, item.kind, item.reason))
        evidence = [excerpts[item.left_id]]
        label = "Возможная ссылка из текста"
        if item.right_id is not None:
            evidence.append(excerpts[item.right_id])
            label = allowed_pairs[key]
        appendix = next(
            (link for link in report.links if link.appendix_candidate and (
                (len(evidence) == 2 and all(excerpt in evidence for excerpt in link.evidence))
                or (item.kind == "reference" and evidence[0] == link.evidence[0])
            )),
            None,
        )
        if appendix is not None:
            appendix.reason += f" Комментарий DeepSeek: {item.reason}"
            continue
        if item.kind == "possible_mismatch":
            report.findings.append(ReportFinding(
                label=label, state="needs_review", source="deepseek", reason=item.reason, evidence=evidence,
            ))
        else:
            report.links.append(ReportLink(
                label=label, state="needs_review", reason=f"Гипотеза DeepSeek. {item.reason}", evidence=evidence,
            ))

    checks = ["Поиск явных ссылок и упоминаний приложений"]
    if any(len({excerpts[key].document_id for key in pair}) == 1 for pair in allowed_pairs):
        checks.append("Сопоставление отсылки с заголовком приложения в одном PDF")
    if any(len({excerpts[key].document_id for key in pair}) == 2 for pair in allowed_pairs):
        checks.append("Сопоставление связанных пунктов в разных PDF и поиск возможных расхождений")
    report.deepseek = ModelStage(
        state="completed",
        reason=(f"Гипотез в переданных выдержках: {len(seen)}." if seen
                else "В переданных выдержках модель не предложила гипотез."),
        excerpts_seen=len(excerpts), checks=checks, suggestions_count=len(seen),
    )
