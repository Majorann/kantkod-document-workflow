from collections.abc import Callable
from copy import copy
from threading import Event

from ..core.ocr import RecognitionInterrupted
from .catalog import BUILTINS, operation_catalog
from .consultation import web_consultation
from .change_impact import ROLE_LABELS, change_impact, needs_review
from .documents import Selected, extract
from .full_analysis import run_full
from .handlers import package, search, spelling, summary
from .models import (
    AIUse, DocumentCoverage, ExecutionContext, FollowUp, GoToSource, OpenOriginal, Progress, Rerun, Result,
)
from .results import Output


def make_result(context, documents, outputs):
    sources = {}
    actions = []
    for output in outputs:
        sources.update(output.sources)
        actions.extend(output.actions)
    consultation = next((output for output in outputs if output.operation == "consultation"), None)
    unique_actions = {action.model_dump_json(): action for action in actions}
    return Result(
        scenario_id=context.scenario_id, document_ids=[document.card.id for document in documents],
        summary=context.scenario.title if documents or consultation else "Прикрепите один или несколько документов.",
        markdown=consultation.web_markdown if consultation else "",
        web_status=consultation.web_status if consultation else "off",
        web_sources=consultation.web_sources if consultation else [],
        operations=[output.row() for output in outputs],
        findings=[item for output in outputs for item in output.findings],
        sources=list(sources.values()), coverage=[output.coverage for output in outputs],
        actions=[
            *unique_actions.values(),
            *(OpenOriginal(document_id=doc.card.id, version=doc.card.version) for doc in documents if doc.card.version),
            *(GoToSource(source_id=key) for key in sources),
            Rerun(scenario_id=context.scenario_id), FollowUp(),
        ],
        ai=[output.ai for output in outputs if output.ai is not None],
        limitations=[issue for output in outputs for issue in output.limitations],
        errors=[issue for output in outputs for issue in output.errors],
    )


def run(
    context: ExecutionContext,
    documents: list[Selected],
    cancel: Event,
    publish: Callable[[Progress, Result], None],
) -> Result:
    outputs = []
    extracted = {}
    catalog = operation_catalog()
    for index, operation in enumerate(context.operations):
        output = Output(operation.id)
        definition = catalog[operation.id]
        eligible = []
        skipped = []
        for document in documents:
            card = document.card
            reason = ""
            if card.format not in context.scenario.formats:
                reason = "Этот формат не включён в сценарий."
            elif card.format not in definition.formats:
                reason = f"Операция поддерживает форматы: {', '.join(definition.formats)}."
            elif not card.version or not document.unchanged():
                reason = card.reason or "Документ изменился. Обновите прикрепления."
            if reason:
                skipped.append(DocumentCoverage(document_id=card.id, format=card.format, state="skipped", reason=reason))
            else:
                eligible.append(document)

        def continue_run(progress, current):
            if skipped:
                current = clone_with_skipped(current, skipped)
            publish(progress, make_result(context, documents, [*outputs, current]))

        if cancel.is_set():
            output.state = "cancelled"
            output.summary = f"{BUILTINS[operation.id].title}: запуск отменён."
            output.add("not_checked", output.summary, code="cancelled")
            skipped.extend(DocumentCoverage(document_id=d.card.id, format=d.card.format, state="skipped",
                                            reason="Запуск отменён.") for d in eligible)
        elif operation.id == "change_impact" and skipped:
            reasons = {item.document_id: item.reason for item in skipped}
            needs_review(output, " ".join(
                f"{role}. {reasons[doc.card.id]}" for role, doc in zip(ROLE_LABELS, documents)
                if doc.card.id in reasons
            ))
        elif not eligible and operation.id != "consultation":
            reason = "Прикрепите один или несколько документов." if not documents else "Нет доступных документов подходящего формата."
            output.unavailable("no_documents", reason)
        else:
            publish(Progress(phase="local", completed=index, total=len(context.operations)),
                    make_result(context, documents, outputs))
            try:
                if operation.id == "full_ai":
                    run_full(context, operation, eligible, output, cancel, continue_run)
                elif operation.id == "package":
                    package(eligible, output, context)
                elif operation.id == "change_impact":
                    change_impact(eligible, output, cancel)
                elif operation.id == "spelling":
                    spelling(eligible, output)
                else:
                    for document in eligible:
                        if document.card.id not in extracted:
                            extracted[document.card.id] = extract(document, cancel)
                    texts = [extracted[document.card.id] for document in eligible]
                    if not cancel.is_set():
                        if operation.id in ("search", "consultation"):
                            if texts or operation.id == "search":
                                search(context, texts, output)
                            elif documents:
                                output.unavailable("no_documents", "Нет доступных файлов для консультации.")
                            else:
                                output.summary = (
                                    "Проверяю вопрос по открытым источникам." if context.permissions.allow_web
                                    else "Для ответа по вашим материалам добавьте файл. Публичный вопрос можно проверить в интернете."
                                )
                        else:
                            summary(context, operation, texts, output)
                    else:
                        raise RecognitionInterrupted()
            except RecognitionInterrupted:
                output.state = "cancelled"
                output.summary = "Запуск отменён во время извлечения текста."
                output.add("not_checked", output.summary, code="cancelled")
                if output.ai:
                    output.ai.state = "cancelled"

            # A local rule can open the same path more than once. Reject evidence if its input changed mid-operation.
            if operation.id != "full_ai" and any(not doc.unchanged() for doc in eligible):
                output = Output(operation.id)
                reason = "Документ изменился во время операции. Обновите прикрепления."
                if operation.id == "change_impact":
                    needs_review(output, reason)
                else:
                    output.unavailable("document_changed", reason)
        if operation.id == "consultation" and not cancel.is_set():
            web_consultation(context, output)
            if output.web_status == "cited" and not documents:
                output.summary = "Найдены интернет-источники."
            elif not documents and output.web_status in ("unavailable", "no_sources"):
                output.state = "unavailable"
        if output.ai is None:
            output.ai = AIUse(operation=operation.id, state=(
                "cancelled" if output.state == "cancelled" else "unavailable"
                if definition.ai != "none" and output.state == "unavailable" else "not_requested"
            ))
        checked = {item.document_id for item in output.coverage.documents}
        output.coverage.documents.extend(
            DocumentCoverage(document_id=doc.card.id, format=doc.card.format, state="skipped", reason=output.summary)
            for doc in eligible if doc.card.id not in checked
        )
        output.coverage.documents.extend(skipped)
        if skipped and output.state == "completed":
            output.state = "partial"
        outputs.append(output)
    return make_result(context, documents, outputs)


def clone_with_skipped(output, skipped):
    clone = copy(output)
    clone.coverage = output.coverage.model_copy(update={"documents": [*output.coverage.documents, *skipped]})
    return clone
