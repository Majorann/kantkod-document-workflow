from pydantic import BaseModel, ValidationError

from ..deepseek import ModelResponse
from .ocr import DocumentOcr, Fragment


class ProposedLink(BaseModel):
    reference_id: str
    appendix_id: str


class ProposedLinks(BaseModel):
    matches: list[ProposedLink]


class LocatedFragment(Fragment):
    page: int


class AppendixCandidate(BaseModel):
    reference: LocatedFragment
    appendix: LocatedFragment


class LinkResolution(BaseModel):
    mock: bool
    candidates: list[AppendixCandidate]
    review_reasons: list[str]


def resolve_appendix_links(
    document: DocumentOcr,
    response: ModelResponse,
    *,
    selected_fragment_ids: frozenset[str],
) -> LinkResolution:
    result = LinkResolution(mock=response.mock, candidates=[], review_reasons=[])
    if not response.data:
        result.review_reasons.append("Модель вернула пустой ответ.")
        return result
    try:
        proposal = ProposedLinks.model_validate(response.data)
    except ValidationError:
        result.review_reasons.append("Ответ модели не содержит корректного списка связей.")
        return result
    if not proposal.matches:
        result.review_reasons.append("Модель не предложила связи для выбранных фрагментов.")
        return result

    fragments: dict[str, LocatedFragment] = {}
    for page in document.pages:
        for fragment in page.fragments:
            if fragment.fragment_id not in selected_fragment_ids:
                continue
            if fragment.fragment_id in fragments:
                result.review_reasons.append(
                    f"В сохранённом разборе повторяется ID фрагмента {fragment.fragment_id}."
                )
                return result
            fragments[fragment.fragment_id] = LocatedFragment(
                **fragment.model_dump(), page=page.number
            )

    for match in proposal.matches:
        reference = fragments.get(match.reference_id)
        appendix = fragments.get(match.appendix_id)
        if reference is None or appendix is None:
            missing = [
                fragment_id
                for fragment_id in (match.reference_id, match.appendix_id)
                if fragment_id not in fragments
            ]
            result.review_reasons.append(
                f"В выбранных фрагментах разбора нет ID: {', '.join(missing)}."
            )
        elif reference.fragment_id == appendix.fragment_id:
            result.review_reasons.append(
                f"Модель указала один фрагмент для обеих сторон связи: {reference.fragment_id}."
            )
        else:
            result.candidates.append(AppendixCandidate(reference=reference, appendix=appendix))
    return result
