import subprocess
import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.checks.completeness import ReviewPacket, appendices
from backend.core.appendix_draft import prepare_draft
from backend.core.library import Document, LibraryEntry
from backend.core.ocr import DocumentOcr, Fragment, Page


def saved_ocr(*pages: tuple[int, list[str]]) -> DocumentOcr:
    return DocumentOcr(
        source="synthetic.pdf",
        sha256="a" * 64,
        pages=[
            Page(number=number, fragments=[
                Fragment(fragment_id=f"p{number}l{line}", line=line, text=text)
                for line, text in enumerate(lines, start=1)
            ])
            for number, lines in pages
        ],
    )


class AppendixDraftTest(unittest.TestCase):
    def test_retains_same_numbers_in_different_parent_sections(self):
        ocr = saved_ocr(
            (4, ["Приложение № 1 к порядку подачи заявлений"]),
            (2, ["Приложение № 1", "к постановлению от 1 мая № 42"]),
            (1, ["Постановление № 42", "Согласно приложению № 1"]),
            (3, ["6", "По форме из приложения", "№ 1 к настоящим", "порядку и условиям."]),
        )
        draft = prepare_draft(ocr, "42")
        self.assertEqual(
            [(mark.fragment_ids, mark.parent_id) for mark in draft.references],
            [(["p1l2"], "act"), (["p3l2", "p3l3", "p3l4"], "p2l1")],
        )
        self.assertEqual(
            [(mark.fragment_ids, mark.parent_id) for mark in draft.headings],
            [(["p2l1", "p2l2"], "act"), (["p4l1"], "p2l1")],
        )
        self.assertEqual(draft.reviewed_pages, [])
        self.assertEqual(draft.proposal, {})
        self.assertFalse(draft.heading_inventory_complete)
        document = Document(
            LibraryEntry(id="synthetic", title="Тестовое постановление", number="42", pdf="synthetic.pdf"),
            Path("synthetic.pdf"), ocr,
        )
        self.assertEqual([row.status for row in appendices(document, draft, 4)], ["needs_review"] * 2)

    def test_unreadable_or_orphaned_headings_remain_for_review(self):
        ocr = saved_ocr(
            (1, ["Постановление № 42", "Согласно приложению N2 ;", "Подаются приложения с пояснениями."]),
            (2, ["Приложение №", "к постановлению № 42"]),
            (3, ["Приложению № 1 к настоящим порядку и условиям"]),
            (4, ["ГРИЛОЖЕШТЕ", "к порядку подачи заявлений"]),
        )
        draft = prepare_draft(ocr, "42")
        self.assertEqual([mark.fragment_ids[0] for mark in draft.references], ["p1l2", "p3l1"])
        self.assertEqual([mark.fragment_ids[0] for mark in draft.headings], ["p2l1", "p4l1"])
        self.assertTrue(all(mark.parent_id is None for mark in draft.references + draft.headings))

    def test_finds_unnumbered_candidates_without_attesting_absence_of_number(self):
        ocr = saved_ocr(
            (1, ["Постановление № 42", "Утвердить изменения согласно", "приложению."]),
            (2, ["Приложение к постановлению от 08 сентября 2021 г. № 42", "Изменения"]),
        )
        draft = prepare_draft(ocr, "42")
        reference, = draft.references
        heading, = draft.headings
        self.assertEqual(reference.fragment_ids, ["p1l2", "p1l3"])
        self.assertEqual(heading.fragment_ids, ["p2l1"])
        self.assertFalse(reference.unnumbered or heading.unnumbered)
        document = Document(
            LibraryEntry(id="synthetic", title="Тестовое постановление", number="42", pdf="synthetic.pdf"),
            Path("synthetic.pdf"), ocr,
        )
        row, = appendices(document, draft, 2)
        self.assertEqual((row.expected_appendix, row.status),
                         ("Возможная ссылка на приложение без номера", "needs_review"))
        self.assertEqual(row.evidence[0].pdf_url, "/api/v1/library/synthetic/pdf#page=1")

    def test_leaves_scope_unknown_after_missing_page_or_conflicting_root(self):
        ocr = saved_ocr(
            (1, ["Постановление № 42"]),
            (2, ["Приложение № 1 к постановлению № 42"]),
            (4, ["Согласно приложению № 1 к настоящему порядку"]),
            (5, ["Приложение № 1 к постановлению № 42"]),
            (6, ["Согласно приложению № 1 к настоящему порядку"]),
            (7, ["Приложение № 2 к постановлению № 17"]),
            (8, ["Согласно приложению № 1 к настоящему порядку"]),
        )
        draft = prepare_draft(ocr, "42")
        self.assertEqual([mark.parent_id for mark in draft.references], [None, None, None])
        self.assertEqual([mark.parent_id for mark in draft.headings], ["act", "act", None])
        no_act_number = prepare_draft(ocr)
        self.assertTrue(all(mark.parent_id is None for mark in no_act_number.headings + no_act_number.references))

    def test_ambiguous_numbers_and_explicit_other_parents_are_not_guessed(self):
        ocr = saved_ocr((1, [
            "Постановление № 42",
            "Согласно приложению № 1–3",
            "Согласно приложению № 1 и приложению № 2",
            "Согласно приложению № 2 к постановлению № 65",
            "Согласно приложению №",
            "4.",
        ]))
        draft = prepare_draft(ocr, "42")
        self.assertEqual([mark.parent_id for mark in draft.references], [None, None, None, "act"])
        self.assertEqual(draft.references[-1].fragment_ids, ["p1l5", "p1l6"])

    def test_rejects_duplicate_page_and_fragment_ids(self):
        repeated_page = saved_ocr((1, ["Согласно приложению № 1"]), (1, ["Согласно приложению № 2"]))
        with self.assertRaisesRegex(ValueError, "номера страниц"):
            prepare_draft(repeated_page)
        repeated_fragment = saved_ocr((1, ["Постановление № 42"]), (2, ["Приложение № 1"]))
        repeated_fragment.pages[1].fragments[0].fragment_id = "p1l1"
        with self.assertRaisesRegex(ValueError, "ID фрагментов"):
            prepare_draft(repeated_fragment)

    def test_cli_creates_review_packet_and_preserves_existing_output(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            source, output = root / "ocr.json", root / "local" / "draft.json"
            source.write_text(saved_ocr((1, ["Постановление № 42", "Согласно приложению №1"])).model_dump_json(),
                              encoding="utf-8-sig")
            command = [sys.executable, "-m", "backend.core.appendix_draft", str(source), str(output),
                       "--act-number", "42"]
            subprocess.run(command, capture_output=True, check=True)
            draft = ReviewPacket.model_validate_json(output.read_text(encoding="utf-8"))
            self.assertEqual(draft.references[0].parent_id, "act")
            output.write_text("ручная разметка", encoding="utf-8")
            second = subprocess.run(command, capture_output=True)
            self.assertEqual(second.returncode, 1)
            self.assertEqual(output.read_text(encoding="utf-8"), "ручная разметка")
            self.assertEqual(list(output.parent.iterdir()), [output])


if __name__ == "__main__":
    unittest.main()
