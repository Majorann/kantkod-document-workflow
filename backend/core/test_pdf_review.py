from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from ..checks.completeness import Mark, ReviewPacket
from .docling_layout import LayoutHeading, LayoutNotes, heading_from_docling
from .library import Document, LibraryEntry
from .ocr import DocumentOcr, Fragment, Page, RecognizedPage
from .pdf_review import PdfReviewPage, PdfReviewRequest, apply_review_packet, locate_quote


class PdfReviewTest(TestCase):
    def test_multiline_quote_requires_one_occurrence(self):
        bounds = [[0.10, 0.30, 0.82, 0.34], [0.10, 0.35, 0.78, 0.40]]
        lines = ["Приказ о  назначении", "ответственного лица"]
        quote = "о назначении\nответственного лица"
        reading = RecognizedPage(number=2, lines=lines, bounds=bounds)
        self.assertEqual(locate_quote(reading, quote), ("located", bounds))
        repeated = RecognizedPage(number=2, lines=lines + lines, bounds=bounds + bounds)
        self.assertEqual(locate_quote(repeated, quote), ("ambiguous", []))
        self.assertEqual(locate_quote(reading, "приложение 4"), ("unmatched", []))

    def test_coordinates_are_required(self):
        quote = "Порядок рассмотрения заявлений"
        reading = RecognizedPage(number=1, lines=[quote], bounds=[[0, 0, 2, 0.1]])
        self.assertEqual(locate_quote(reading, quote), ("unmatched", []))

    def test_overlapping_matches_are_ambiguous(self):
        reading = RecognizedPage(number=1, lines=["акт акт акт"], bounds=[[0, 0, 1, 0.1]])
        self.assertEqual(locate_quote(reading, "акт акт"), ("ambiguous", []))

    def test_shortened_reviewed_quote_uses_a_unique_source_anchor(self):
        digest = "b" * 64
        quote = "ПРИЛОЖЕНИЕ № 1 … о порядке обращения"
        line = "к порядку подачи и рассмотрения заявлений"
        saved_page = Page(number=2, fragments=[Fragment(fragment_id="mark", text=line, line=1)])
        ocr = DocumentOcr(source="test.pdf", sha256=digest, pages=[saved_page])
        packet = ReviewPacket(sha256=digest, reviewed_pages=[2], references=[], proposal={},
                              headings=[Mark(fragment_ids=["mark"], verified_text=quote)])
        bounds = [[0.10, 0.30, 0.82, 0.34]]
        reading = RecognizedPage(number=2, lines=[line], bounds=bounds)
        with TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "review.json").write_text(packet.model_dump_json(), encoding="utf-8")
            entry = LibraryEntry(id="test", title="Тестовый PDF", pdf=root / "test.pdf", appendix_check="review.json")
            document = Document(entry=entry, path=entry.pdf, ocr=ocr)
            request = PdfReviewRequest(page=2, quote=quote)
            preview = PdfReviewPage(png="", total_pages=2, bounds=[], state="unmatched")
            with patch("backend.core.pdf_review.library_path", return_value=root / "library.json"):
                apply_review_packet(document, request, reading, preview)
            self.assertEqual(preview.state, "located_anchor")
            self.assertEqual(preview.bounds, bounds)

    def test_docling_hint_requires_matching_file_and_one_candidate(self):
        digest = "a" * 64
        heading = LayoutHeading(page=2, text="ПРИЛОЖЕНИЕ № 1")
        notes = LayoutNotes(sha256=digest, headings=[heading])
        with TemporaryDirectory() as directory:
            path = Path(directory) / "notes.json"
            with patch("backend.core.docling_layout.notes_file", return_value=path):
                path.write_text(notes.model_dump_json(), encoding="utf-8")
                self.assertEqual(heading_from_docling(digest, 2), heading.text)
                self.assertIsNone(heading_from_docling("b" * 64, 2))
                self.assertIsNone(heading_from_docling(digest, 3))
                notes.headings.append(LayoutHeading(page=2, text="ПРИЛОЖЕНИЕ № 2"))
                path.write_text(notes.model_dump_json(), encoding="utf-8")
                self.assertIsNone(heading_from_docling(digest, 2))
