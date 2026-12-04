import unittest
from datetime import date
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

    def mark_unnumbered_root(self):
        self.document.entry.date = date(2021, 9, 8)
        reference = self.packet.references[0]
        reference.unnumbered = True
        reference.verified_text = "согласно приложению."
        heading = self.packet.headings[0]
        heading.unnumbered = True
        heading.verified_text = (
            "Приложение\nк постановлению от 08 сентября 2021 г. № 42\nПорядок подачи заявления"
        )

    def test_confirmed_unnumbered_root_and_numbered_nested_appendix(self):
        self.mark_unnumbered_root()
        act, order = self.rows()
        self.assertEqual((act.expected_appendix, act.status, act.found_page),
                         ("Приложение без номера к постановлению", "pass", 2))
        self.assertEqual([source.side for source in act.evidence], ["reference", "appendix"])
        self.assertEqual((order.expected_appendix, order.status, order.found_page),
                         ("Приложение № 1 к порядку из приложения без номера", "pass", 4))

    def test_ocr_omission_is_not_a_confirmed_unnumbered_reference(self):
        self.mark_unnumbered_root()
        self.packet.references[0].verified_text = None
        for text, description in (
            ("согласно приложению.", "Возможная ссылка на приложение без номера"),
            ("согласно приложению №;", "Ссылка с неустановленным номером"),
            ("согласно приложению .М2 ;", "Ссылка с неустановленным номером"),
        ):
            with self.subTest(text=text):
                self.packet.references[0].unnumbered = False
                self.document.ocr.pages[0].fragments[0].text = text
                row = self.rows()[0]
                self.assertEqual((row.expected_appendix, row.status, row.found_page), (description, "needs_review", None))

    def test_unnumbered_attestation_cannot_override_a_number_or_wrong_act(self):
        self.mark_unnumbered_root()
        reference, heading = self.packet.references[0], self.packet.headings[0]
        reference_text, heading_text = reference.verified_text, heading.verified_text
        for obj, original, changed in (
            (reference, reference_text, "согласно приложению № 1."),
            (reference, reference_text, "согласно приложению к указанному постановлению."),
            (heading, heading_text, heading_text.replace("Приложение", "Приложение № 1")),
            (heading, heading_text, heading_text.replace("2021", "2020")),
            (heading, heading_text, heading_text.replace("№ 42", "№ 77")),
            (heading, heading_text, "Приложение к постановлению № 42\nИзменения к закону от 08 сентября 2021 г."),
        ):
            with self.subTest(text=changed):
                obj.verified_text = changed
                row = self.rows()[0]
                self.assertEqual((row.status, row.found_page), ("needs_review", None))
                obj.verified_text = original

    def test_confirmed_unnumbered_heading_can_cite_parent_number_before_date(self):
        self.mark_unnumbered_root()
        self.packet.headings[0].verified_text = (
            "Приложение к постановлению № 42 от 08 сентября 2021 г.\nПорядок подачи заявления"
        )
        self.assertEqual((self.rows()[0].status, self.rows()[0].found_page), ("pass", 2))

    def test_multiple_unnumbered_headings_require_review_even_with_one_suggestion(self):
        self.mark_unnumbered_root()
        self.packet.headings.append(Mark(
            fragment_ids=["p5"], parent_id="act", unnumbered=True,
            verified_text=self.packet.headings[0].verified_text,
        ))
        row = self.rows()[0]
        self.assertEqual((row.status, row.found_page), ("needs_review", None))
        self.assertIn("несколько", row.reason)
        self.assertEqual([source.fragment_id for source in row.evidence if source.side == "appendix"], ["p2", "p5"])

    def test_unmatched_unnumbered_reference_does_not_assert_absence(self):
        self.mark_unnumbered_root()
        self.packet.references = self.packet.references[:1]
        self.packet.headings = []
        self.packet.proposal = {"matches": [], "unmatched_reference_ids": ["p1"]}
        row, = self.rows()
        self.assertEqual((row.status, row.found_page), ("needs_review", None))
        self.assertIn("Не подтверждён подходящий заголовок без номера", row.reason)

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
