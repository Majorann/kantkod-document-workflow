import re
from typing import Literal

from pydantic import Field, StrictBool

from .. import deepseek
from .catalog import BUILTINS
from .handlers import MODEL_ERRORS
from .models import Format, OperationId, StrictModel


class RoutingRequest(StrictModel):
    query: str = Field(max_length=4000)
    formats: list[Format] = Field(default_factory=list, max_length=20)
    approved: StrictBool = False


class ScenarioChoice(StrictModel):
    scenario_id: OperationId


class RoutingResult(StrictModel):
    scenario_id: OperationId | Literal["chat"]
    method: Literal["local", "deepseek"]
    uncertain: bool = False


INTENTS = (
    ("change_impact", r"стар\w+\s+редакци|нов\w+\s+редакци|изменил\w*\s+(?:ли\s+)?(?:срок|дедлайн)|"
                      r"свер\w+\s+срок|влияни\w+\s+изменен|что затронуло изменен"),
    ("full_ai", r"полн\w+\s+(?:ии[- ]?)?провер|комплексн\w+\s+(?:провер|анализ)|"
                r"проверь\w*\s+(?:вс[её]|на противоречия|документ целиком)|противоречи\w+\s+в документ"),
    ("package", r"комплектност|провер\w+\s+комплект|все ли приложен|не хватает приложен|"
                r"провер\w+\s+(?:наличие\s+)?приложен|забыли\s+прилож|чего\s+(?:не хватает|недостаёт)"),
    ("spelling", r"орфограф|опечатк|пунктуац|грамматик|правописан|вычитай"),
    ("summary", r"сводк|резюм|кратк\w*\s+(?:излож|перескаж|расскажи)|"
                r"выдел\w+\s+(?:главн|ключев|сроки|ответствен)|таблиц\w*\s+поручен"),
    ("consultation", r"консультаци|проконсультиру|что нужно сверить|какой документ примен"),
)
SEARCH = re.compile(r"^(?:№|\d|где\b|найд\w*\b|покаж\w*\b|(?:в\s+)?како\w*\b|кто\b|когда\b|сколько\b|"
                    r"что\s+(?:написано|говорится)|а\s+для\b)", re.I)
EXAMPLES = {
    "search": ["В какой срок отдел готовит ответ?", "Найди приказ № 482"],
    "summary": ["Расскажи самое важное", "Выдели сроки, исполнителей и поручения"],
    "consultation": ["Что из этого действует и что надо сверить?", "Как применить эти правила к обращению?"],
    "package": ["Какие бумаги забыли приложить?", "Все ли ссылки ведут к приложенным документам?"],
    "change_impact": ["В проекте изменили срок. Нужно ли обновить инструкцию?"],
    "spelling": ["Вычитай текст и отметь ошибки в словах"],
    "full_ai": ["Проверь документ целиком на противоречия и ошибки"],
}


def choose_scenario(request: RoutingRequest) -> RoutingResult:
    query = request.query.strip()
    if not request.formats:
        return RoutingResult(scenario_id="chat", method="local")
    matches = [operation for operation, pattern in INTENTS if re.search(pattern, query, re.I)]
    if matches:
        # A request to check everything can name individual checks as its focus.
        chosen = next((name for name in ("change_impact", "full_ai") if name in matches), matches[0])
        return RoutingResult(scenario_id=chosen, method="local")
    if not query or SEARCH.search(query):
        return RoutingResult(scenario_id="search", method="local")
    if request.approved and deepseek.live_available():
        allowed = {key: draft.title for key, draft in BUILTINS.items()
                   if key == "search" or set(request.formats).intersection(draft.formats)}
        try:
            answer = deepseek.request_scenario_draft(
                query, [{"id": key, "title": title, "description": BUILTINS[key].description,
                         "examples": EXAMPLES[key]} for key, title in allowed.items()],
                instructions='Classify the user task, without performing it. Return only '
                             '{"scenario_id":"one ID from operations"}. Choose search for questions '
                             'about document content. Do not invent IDs or document roles.',
            )
            choice = ScenarioChoice.model_validate(answer.data)
            if not answer.mock and choice.scenario_id in allowed:
                return RoutingResult(scenario_id=choice.scenario_id, method="deepseek")
        except MODEL_ERRORS:
            pass
    return RoutingResult(scenario_id="search", method="local", uncertain=True)
