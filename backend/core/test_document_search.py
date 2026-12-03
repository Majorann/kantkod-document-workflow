import unittest
from pathlib import Path

from backend.core.document_search import SearchRequest, search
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


if __name__ == "__main__":
    unittest.main()
