import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend.core.document_search import SearchRequest, keywords, search
from backend.core.library import Document, LibraryEntry
from backend.core.ocr import DocumentOcr, Fragment, Page


class SignatureSearchTest(unittest.TestCase):
    def search_signature(self, lines):
        source = Path("synthetic.pdf")
        entry = LibraryEntry(id="synthetic", title="Тестовое постановление", pdf=source)
        ocr = DocumentOcr(source=source.name, sha256="a" * 64, pages=[
            Page(number=1, fragments=[
                Fragment(fragment_id=f"line-{number}", line=number, text=line)
                for number, line in enumerate(lines, start=1)
            ]),
        ])
        return search(
            {entry.id: Document(entry=entry, path=source, ocr=ocr)},
            SearchRequest(question="Кто его подписал?", document_id=entry.id),
        )

    def test_publication_clause_interleaved_by_ocr(self):
        for clause in ("о официального опубликования.", "официального опубликования."):
            with self.subTest(clause=clause):
                result = self.search_signature([
                    "Постановление вступает в силу со",
                    "Губернатор",
                    "Калининградской области",
                    clause,
                    "А.А. Тестов",
                ])
                self.assertEqual((result.status, result.answer), ("answered", "А.А. Тестов"))
                proof, = result.evidence
                self.assertEqual(proof.pdf_url, "/api/v1/library/synthetic/pdf#page=1")
                self.assertEqual(proof.source_ids, ("line-2", "line-3", "line-4", "line-5"))
                self.assertIn(result.answer, proof.quote)

    def test_standard_signature_still_works(self):
        result = self.search_signature(["Директор", "учреждения", "А.А. Тестов"])
        self.assertEqual((result.status, result.answer), ("answered", "А.А. Тестов"))

    def test_unrelated_interleaved_text_does_not_confirm_signature(self):
        result = self.search_signature([
            "Губернатор",
            "Калининградской области",
            "сведения об исполнителе.",
            "А.А. Тестов",
        ])
        self.assertEqual(result.status, "no_evidence")
        self.assertIsNone(result.answer)


class SemanticSearchTest(unittest.TestCase):
    question = "Кто оплачивает билеты?"
    quote = "Расходы на проезд компенсирует учреждение."

    @staticmethod
    def document(document_id, passages):
        source = Path(f"{document_id}.pdf")
        entry = LibraryEntry(id=document_id, title="Синтетический документ", pdf=source)
        ocr = DocumentOcr(source=source.name, sha256="a" * 64, pages=[
            Page(number=number, fragments=[
                Fragment(fragment_id=f"page-{number}-line-1", line=1, text=text),
            ])
            for number, text in passages
        ])
        return Document(entry=entry, path=source, ocr=ocr)

    def test_paraphrase_returns_the_original_page_without_word_overlap(self):
        distractor = "В столовой обновлено обеденное меню."
        first = self.document("first", [(1, distractor), (4, self.quote)])
        second = self.document("second", [(1, "Командировочные возмещает работодатель.")])
        library = {doc.entry.id: doc for doc in (first, second)}
        self.assertFalse(keywords(self.question) & keywords(self.quote))

        with patch("backend.core.document_search.similarity_scores", return_value=[[0.75, 0.88]]) as scores:
            result = search(library, SearchRequest(question=self.question, document_id="first"))

        scores.assert_called_once_with(self.question, [(distractor, self.quote)])
        self.assertEqual((result.status, result.answer), ("excerpts", None))
        self.assertEqual([document.id for document in result.documents], ["first"])
        excerpt, = result.evidence
        self.assertEqual((excerpt.quote, excerpt.page), (self.quote, 4))
        self.assertEqual(excerpt.source_ids, ("page-4-line-1",))
        self.assertEqual(excerpt.pdf_url, "/api/v1/library/first/pdf#page=4")

    def test_weak_similarity_with_no_keyword_match_returns_no_evidence(self):
        document = self.document("first", [(4, self.quote)])
        with patch("backend.core.document_search.similarity_scores", return_value=[[0.79]]):
            result = search({"first": document}, SearchRequest(question=self.question))
        self.assertEqual((result.status, result.evidence), ("no_evidence", []))

    def test_missing_model_uses_keyword_search(self):
        document = self.document("first", [(4, self.quote)])
        with TemporaryDirectory() as directory, patch.dict(os.environ, {"KANTKOD_SEMANTIC_MODEL_DIR": directory}):
            result = search({"first": document}, SearchRequest(question="Расходы на проезд"))
        self.assertEqual(result.status, "excerpts")
        self.assertEqual([excerpt.quote for excerpt in result.evidence], [self.quote])

    def test_scoped_overview_shows_opening_of_selected_document(self):
        selected = self.document("first", [(1, self.quote), (4, "Прочие положения.")])
        other = self.document("second", [(1, "Текст другого документа.")])
        result = search({"first": selected, "second": other}, SearchRequest(
            question="О чём этот документ?", document_id="first",
        ))
        self.assertEqual([(item.document_id, item.page, item.quote) for item in result.evidence], [
            ("first", 1, self.quote),
        ])

    def test_scoped_overview_with_missing_opening_explains_ocr_gap(self):
        selected = self.document("first", [(4, self.quote)])
        result = search({"first": selected}, SearchRequest(question="О чем документ?", document_id="first"))
        self.assertEqual(result.status, "no_evidence")
        self.assertIn("первой страницы", result.message)


if __name__ == "__main__":
    unittest.main()
