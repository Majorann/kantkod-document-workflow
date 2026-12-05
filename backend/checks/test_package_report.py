import hashlib
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import deepseek, main
from backend.checks.package_deadline import PackageCheckRequest
from backend.checks.package_report import AMENDED_ACT_LABEL, build_package_report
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


class PackageReportAmendmentsTest(unittest.TestCase):
    issuer = "ПРАВИТЕЛЬСТВО КАЛИНИНГРАДСКОЙ ОБЛАСТИ"
    revised = [issuer, "ПОСТАНОВЛЕНИЕ", "от 25 ноября 2020 г. № 855"]
    previous = [issuer, "ПОСТАНОВЛЕНИЕ", "от 20 июля 2021 г. № 432"]

    def test_unreadable_own_date_does_not_claim_self_reference_is_missing(self):
        links = self.report({"act": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от C4 октября 2021 г. N2 655",
                                     "Приложение к постановлению Правительства Калининградской области от 04 октября 2021 г. М 655"]})
        link, = [item for item in links if "655" in item.label]
        self.assertEqual(link.state, "needs_review")
        self.assertIn("реквизиты", link.reason.lower())

    def test_unreadable_other_cover_prevents_claim_of_absence(self):
        links = self.report({"source": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от 21 октября 2021 г. № 703",
                                        "В соответствии с постановлением Правительства Калининградской области от 04 октября 2021 г. № 655"],
                             "possible": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от C4 октября 2021 г. N2 655"]})
        link, = [item for item in links if "655" in item.label]
        self.assertEqual(link.state, "needs_review")

    def test_unreadable_cover_prevents_confirming_unique_match(self):
        links = self.report({"source": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от 21 октября 2021 г. № 703",
                                        "В соответствии с постановлением Правительства Калининградской области от 25 ноября 2020 г. № 855"],
                             "target": self.revised,
                             "unclear": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от C5 ноября 2020 г. № 855"]})
        link, = [item for item in links if "855" in item.label]
        self.assertEqual(link.state, "needs_review")

    def report(self, texts):
        with TemporaryDirectory() as directory:
            documents = []
            for name, lines in texts.items():
                path = Path(directory) / f"{name}.pdf"
                pdf = f"%PDF-1.4 synthetic {name}".encode()
                path.write_bytes(pdf)
                ocr = DocumentOcr(source=path.name, engine="synthetic", sha256=hashlib.sha256(pdf).hexdigest(), pages=[
                    Page(number=1, fragments=[
                        Fragment(fragment_id=f"{name}-{index}", line=index, text=text)
                        for index, text in enumerate(lines, start=1)
                    ]),
                ])
                documents.append(Document(LibraryEntry(id=name, title=name, pdf=path.name), path, ocr))
            with patch("backend.checks.package_report.pdf_page_count", return_value=1):
                return build_package_report(documents).links

    def amendment(self, number="№ 855"):
        return [
            self.issuer, "ПОСТАНОВЛЕНИЕ", "от 21 октября 2021 г. № 703",
            f"О внесении изменения в постановление Правительства Калининградской области от 25 ноября 2020 года {number}",
            "1. Внести в постановление Правительства Калининградской области",
            f"от 25 ноября 2020 года {number} (с изменением, внесенным постановлением Правительства",
            "Калининградской области от 20 июля 2021 года № 432) следующее изменение:",
        ]

    def test_only_direct_target_moves_up_with_both_sources(self):
        links = self.report({"amending": self.amendment(), "revised": self.revised, "previous": self.previous})
        direct, previous = links
        self.assertEqual((direct.label, direct.state), (AMENDED_ACT_LABEL, "matched"))
        self.assertEqual([item.document_id for item in direct.evidence], ["amending", "revised"])
        self.assertIn("Внести в постановление", direct.evidence[0].quote)
        self.assertEqual([item.pdf_url.rsplit("#", 1)[-1] for item in direct.evidence], ["page=1", "page=1"])
        self.assertIn("№ 432", previous.label)
        self.assertEqual(previous.state, "matched")

    def test_clear_absent_target_names_the_file_to_add(self):
        direct, previous = self.report({"amending": self.amendment(), "previous": self.previous})
        self.assertEqual(direct.state, "mentioned")
        self.assertEqual(direct.reason, "Добавьте постановление № 855 от 25.11.2020")
        self.assertEqual([item.document_id for item in direct.evidence], ["amending"])
        self.assertEqual(previous.state, "matched")

    def test_damaged_number_keeps_a_review_even_when_target_is_present(self):
        for text in ("855", "Jf2 855", "№ 8S5", "№ 85 5"):
            with self.subTest(text=text):
                direct, = [link for link in self.report({"amending": self.amendment(text), "revised": self.revised})
                           if link.label == AMENDED_ACT_LABEL]
                self.assertEqual(direct.state, "needs_review")
                self.assertEqual([item.document_id for item in direct.evidence], ["amending"])

    def test_partial_number_cannot_select_a_prefix_or_a_guessed_target(self):
        for number in ("№ 75?0", "№ 75�0", "№ 75*0", "№ 75 ?0", "№ 75?"):
            with self.subTest(number=number):
                links = self.report({
                    "amending": self.amendment(number),
                    "prefix": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от 25 ноября 2020 г. № 75"],
                    "possible": [self.issuer, "ПОСТАНОВЛЕНИЕ", "от 25 ноября 2020 г. № 7530"],
                })
                direct, = [link for link in links if link.label == AMENDED_ACT_LABEL]
                self.assertEqual(direct.state, "needs_review")
                source, = direct.evidence
                self.assertIn(number, source.quote)
                self.assertEqual(source.pdf_url, "/api/v1/library/amending/pdf#page=1")
                self.assertFalse(any("№ 75" in link.reason or link.state == "matched" for link in links))

    def test_complete_composite_numbers_still_match(self):
        for number in ("12/34", "56-78", "15 – рп", "97-ФЗ"):
            with self.subTest(number=number):
                target = [self.issuer, "ПОСТАНОВЛЕНИЕ", f"от 25 ноября 2020 г. № {number}."]
                direct, *_ = self.report({"amending": self.amendment(f"№ {number}"), "target": target})
                self.assertEqual(direct.state, "matched")
                self.assertEqual([item.document_id for item in direct.evidence], ["amending", "target"])

    def test_ambiguous_or_different_issuer_prevents_confirmation(self):
        for files in (
            {"first": self.revised, "second": self.revised},
            {"federal": ["ПРАВИТЕЛЬСТВО РОССИЙСКОЙ ФЕДЕРАЦИИ", *self.revised[1:]]},
        ):
            with self.subTest(files=files.keys()):
                links = self.report({"amending": self.amendment(), **files})
                self.assertEqual(links[0].state, "needs_review")
                self.assertFalse(any(link.state == "matched" for link in links))

    def test_background_or_quoted_amendment_stays_below(self):
        links = self.report({
            "source": [*self.previous, "В соответствии с постановлением от 25 ноября 2020 года № 855.",
                       "Привести пример «", "Внести в постановление от 25 ноября 2020 года № 855 изменения.»"],
            "revised": self.revised,
        })
        self.assertTrue(links)
        self.assertTrue(all(link.label != AMENDED_ACT_LABEL for link in links))
