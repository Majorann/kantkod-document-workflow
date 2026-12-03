import unittest
from pathlib import Path

from backend.checks.completeness import Mark, ReviewPacket, appendices
from backend.core.library import Document, LibraryEntry
from backend.core.ocr import DocumentOcr, Fragment, Page


class CompletenessTest(unittest.TestCase):
    def setUp(self):
        source = [
            "согласно приложению № 1",
            "Приложение № 1 к постановлению № 42\nПорядок подачи заявления",
            "по форме согласно приложению № 1 к настоящим порядку и условиям",
            "Приложение № 1 к порядку подачи заявления",
            "Последняя страница тестового документа",
        ]
        sha = "a" * 64
        self.document = Document(
            LibraryEntry(id="synthetic", title="Тестовое постановление", number="42", pdf="synthetic.pdf"),
            Path("synthetic.pdf"),
            DocumentOcr(source="synthetic.pdf", sha256=sha, pages=[
                Page(number=i, fragments=[Fragment(fragment_id=f"p{i}", line=1, text=text)])
                for i, text in enumerate(source, start=1)
            ]),
        )
        self.packet = ReviewPacket(
            sha256=sha, reviewed_pages=[1, 2, 3, 4, 5], heading_inventory_complete=True,
            references=[
                Mark(fragment_ids=["p1"], parent_id="act"),
                Mark(fragment_ids=["p3"], parent_id="p2"),
            ],
            headings=[
                Mark(fragment_ids=["p2"], parent_id="act", section_marker="подачи заявления"),
                Mark(fragment_ids=["p4"], parent_id="p2"),
            ],
            proposal={"matches": [
                {"reference_id": "p1", "appendix_id": "p2"},
                {"reference_id": "p3", "appendix_id": "p4"},
            ]},
        )

    def rows(self):
        return appendices(self.document, self.packet, page_count=5)

    def absent(self):
        self.packet.headings.pop()
        self.packet.proposal["matches"].pop()
        self.packet.proposal["unmatched_reference_ids"] = ["p3"]

    def test_separates_same_number_by_parent_and_links_evidence(self):
        act, order = self.rows()
        self.assertEqual([(act.status, act.found_page), (order.status, order.found_page)], [("pass", 2), ("pass", 4)])
        self.assertEqual([source.side for source in order.evidence], ["reference", "appendix", "context"])
        self.assertTrue(order.evidence[1].pdf_url.endswith("#page=4"))

    def test_reads_parent_phrases_split_across_adjacent_ocr_fragments(self):
        root, reference, nested = self.document.ocr.pages[1:4]
        for page, mark, first, continued in (
            (root, self.packet.headings[0], "Приложение № 1 к", "постановлению № 42\nПорядок подачи заявления"),
            (reference, self.packet.references[1], "согласно приложению № 1 к настоящим", "порядку и условиям"),
            (nested, self.packet.headings[1], "Приложение № 1 к", "порядку подачи заявления"),
        ):
            initial = page.fragments[0]
            initial.text = first
            continuation_id = f"{initial.fragment_id}-continued"
            page.fragments.append(Fragment(fragment_id=continuation_id, line=2, text=continued))
            mark.fragment_ids.append(continuation_id)
        self.assertEqual([(row.status, row.found_page) for row in self.rows()], [("pass", 2), ("pass", 4)])

    def test_wrong_parent_and_multiple_proposals_require_review(self):
        self.packet.proposal["matches"][1]["appendix_id"] = "p2"
        row = self.rows()[1]
        self.assertEqual(row.status, "needs_review")
        self.assertIn("родительский раздел", row.reason)
        self.packet.proposal["matches"].append({"reference_id": "p3", "appendix_id": "p4"})
        self.assertIn("несколько", self.rows()[1].reason)

    def test_other_act_number_does_not_confirm_parent(self):
        self.document.ocr.pages[1].fragments[0].text = "Приложение № 42 к постановлению № 77"
        self.assertTrue(all(row.status == "needs_review" for row in self.rows()))

    def test_duplicate_matching_heading_requires_review_even_if_mock_selects_one(self):
        self.document.ocr.pages[4].fragments[0].text = "Приложение № 1 к порядку подачи заявления"
        self.packet.headings.append(Mark(fragment_ids=["p5"], parent_id="p2"))
        row = self.rows()[1]
        self.assertEqual(row.status, "needs_review")
        self.assertEqual(sum(item.side == "appendix" for item in row.evidence), 2)

    def test_absence_uses_independently_reviewed_coverage(self):
        self.absent()
        row = self.rows()[1]
        self.assertEqual((row.status, row.found_page), ("mismatch", None))
        self.assertEqual(row.evidence[-1].locator, "Страницы PDF 1–5")
        self.packet.heading_inventory_complete = False
        self.assertEqual(self.rows()[1].status, "needs_review")
        self.packet.heading_inventory_complete = True
        self.packet.reviewed_pages.remove(5)
        self.assertIn("просмотр страниц PDF 5", self.rows()[1].reason)

    def test_missing_ocr_cannot_produce_absence(self):
        self.absent()
        self.document.ocr.pages.pop()
        self.assertTrue(all(row.status == "needs_review" for row in self.rows()))
        self.assertIn("нет текста на страницах PDF 5", self.rows()[1].reason)

    def test_empty_model_and_unknown_id_require_review(self):
        self.packet.proposal = {}
        self.assertIn("пустой ответ", self.rows()[0].reason)
        self.packet.proposal = {"matches": [{"reference_id": "p1", "appendix_id": "unknown"}]}
        self.assertIn("unknown", self.rows()[0].reason)

    def test_ambiguous_parent_or_false_absence_require_review(self):
        self.packet.references[1].parent_id = None
        self.assertIn("родительский раздел ссылки", self.rows()[1].reason)
        self.packet.references[1].parent_id = "p2"
        self.packet.proposal["matches"].pop()
        self.packet.proposal["unmatched_reference_ids"] = ["p3"]
        row = self.rows()[1]
        self.assertEqual(row.status, "needs_review")
        self.assertIn("есть подходящий заголовок", row.reason)


if __name__ == "__main__":
    unittest.main()
