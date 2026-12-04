import hashlib
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import deepseek, main
from backend.checks.package_deadline import PackageCheckRequest
from backend.checks.package_report import build_package_report
from backend.checks.package_semantic import add_semantic_stage
from backend.core.library import Document, LibraryEntry
from backend.core.ocr import DocumentOcr, Fragment, Page


MAIN = ["ПОСТАНОВЛЕНИЕ", "от 5 марта 2025 г. N2 301"]
REFERENCE = ["Утвердить порядок согласно приложению."]
HEADING = ["ПРИЛОЖЕНИЕ", "к постановлению Правительства", "от 5 марта 2025 г. М 301"]


class PackageDeadlineRevisionTest(unittest.TestCase):
    def test_replacement_requires_current_evidence_from_both_files(self):
        def make_document(document_id, page, days, *, missing=False):
            path = root / f"{document_id}.pdf"
            payload = f"%PDF-1.4 synthetic {document_id}".encode()
            path.write_bytes(payload)
            text = (
                f"7. Отдел готовит ответ на первичное обращение в течение {days} календарных дней со дня регистрации. "
                "8. Отдел готовит ответ на повторное обращение в течение 30 календарных дней со дня регистрации."
            )
            pages = [Page(number=number, fragments=[
                Fragment(fragment_id=f"{document_id}-{number}", line=1, text=text if number == page else "Заголовок")
            ]) for number in range(1, page + 1) if not (missing and number == page)]
            ocr = DocumentOcr(source=path.name, engine="synthetic", sha256=hashlib.sha256(payload).hexdigest(), pages=pages)
            return Document(LibraryEntry(id=document_id, title=document_id, pdf=path.name), path, ocr)

        with TemporaryDirectory() as directory:
            root = Path(directory)
            documents = {
                "project": make_document("project", 2, 15),
                "original": make_document("original", 3, 30),
                "corrected": make_document("corrected", 3, 15),
                "incomplete": make_document("incomplete", 3, 15, missing=True),
            }
            with (
                patch.object(main, "library_or_error", return_value=documents),
                patch("backend.checks.package_deadline.pdf_page_count", side_effect=lambda path: 2 if path.stem == "project" else 3),
            ):
                reports = [main.run_package_check(PackageCheckRequest(draft_id="project", instruction_id=version))
                           for version in ("original", "corrected", "incomplete")]

        self.assertEqual([report.status for report in reports], ["mismatch", "match", "needs_review"])
        self.assertEqual([[source.page for source in report.evidence] for report in reports], [[2, 3], [2, 3], [2]])
        self.assertEqual(reports[1].evidence[1].pdf_url, "/api/v1/library/corrected/pdf#page=3")
        self.assertIn("страницах 3", reports[2].reason)


class PackageReportAppendixTest(unittest.TestCase):
    def report(self, pages, total_pages):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "synthetic.pdf"
            pdf = b"%PDF-1.4 synthetic package report fixture"
            path.write_bytes(pdf)
            ocr = DocumentOcr(
                source=path.name, engine="synthetic", sha256=hashlib.sha256(pdf).hexdigest(),
                pages=[
                    Page(number=number, fragments=[
                        Fragment(fragment_id=f"p{number}l{line}", line=line, text=text)
                        for line, text in enumerate(lines, start=1)
                    ]) for number, lines in pages.items()
                ],
            )
            document = Document(LibraryEntry(id="synthetic", title="Учебный акт", pdf=path.name), path, ocr)
            with (
                patch("backend.checks.package_report.pdf_page_count", return_value=total_pages),
                patch("backend.checks.completeness.pdf_page_count", return_value=total_pages),
            ):
                return build_package_report([document])

    def test_candidate_pairs_reference_and_unambiguous_heading(self):
        report = self.report({1: MAIN, 2: REFERENCE, 3: HEADING}, 3)
        link, = report.links
        self.assertEqual(link.state, "needs_review")
        self.assertEqual([item.page for item in link.evidence], [2, 3])
        self.assertFalse(report.findings)
        pair, = report.review_pairs
        self.assertEqual([item.evidence.page for item in pair.excerpts], [2, 3])

    def test_ambiguous_or_different_heading_stays_open(self):
        for headings in [
            {3: HEADING, 4: HEADING},
            {3: [*HEADING[:2], "от 7 марта 2025 г. М 301"]},
        ]:
            with self.subTest(headings=headings):
                report = self.report({1: MAIN, 2: REFERENCE, **headings}, max(headings))
                link, = [item for item in report.links if item.state == "needs_review"]
                self.assertEqual(link.state, "needs_review")
                self.assertEqual([item.page for item in link.evidence], [2])
                self.assertFalse(report.review_pairs)

    def test_incomplete_ocr_keeps_reference_open(self):
        report = self.report({1: MAIN, 2: REFERENCE, 4: HEADING}, 4)
        self.assertEqual(report.documents[0].state, "partial")
        self.assertEqual((report.documents[0].text_pages, report.documents[0].total_pages), (3, 4))
        self.assertEqual(report.links[0].state, "needs_review")
        self.assertFalse(report.review_pairs)

    def test_model_gets_both_pages_and_zero_does_not_close_review(self):
        report = self.report({1: MAIN, 2: REFERENCE, 3: HEADING}, 3)
        with (
            patch.dict("os.environ", {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
                                      "DEEPSEEK_API_KEY": "synthetic-test"}),
            patch("backend.checks.package_semantic.deepseek.request_json",
                  return_value=deepseek.ModelResponse(mock=False, data={"suggestions": []})) as provider,
        ):
            add_semantic_stage(report, version=report.report_version)
        fragments, = provider.call_args.args
        self.assertEqual([fragment.page for fragment in fragments], [2, 3])
        self.assertEqual(provider.call_args.kwargs["related_fragment_pairs"],
                         (tuple(sorted(fragment.fragment_id for fragment in fragments)),))
        self.assertEqual(report.deepseek.excerpts_seen, 2)
        self.assertEqual(report.deepseek.suggestions_count, 0)
        self.assertIn("В переданных выдержках", report.deepseek.reason)
        self.assertEqual(report.links[0].state, "needs_review")

    def test_model_does_not_duplicate_appendix_review(self):
        report = self.report({1: MAIN, 2: REFERENCE, 3: HEADING}, 3)
        first, second = report.review_pairs[0].excerpts
        suggestions = [
            {"left_id": first.excerpt_id, "kind": "reference", "reason": "Есть отсылка к приложению."},
            {"left_id": first.excerpt_id, "right_id": second.excerpt_id, "kind": "related",
             "reason": "Реквизиты заголовка совпали."},
        ]
        with (
            patch.dict("os.environ", {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
                                      "DEEPSEEK_API_KEY": "synthetic-test"}),
            patch("backend.checks.package_semantic.deepseek.request_json",
                  return_value=deepseek.ModelResponse(mock=False, data={"suggestions": suggestions})),
        ):
            add_semantic_stage(report, version=report.report_version)
        link, = report.links
        self.assertEqual(link.state, "needs_review")
        self.assertEqual([item.page for item in link.evidence], [2, 3])
        self.assertIn("Реквизиты заголовка совпали.", link.reason)
