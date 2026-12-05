import hashlib
import json
import unittest
from dataclasses import replace
from datetime import date
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import HTTPException
from pydantic import ValidationError

from backend.checks.document_checklist import ChecklistRequest, build_document_checklist
from backend.core.library import Document, LibraryEntry
from backend.core.ocr import DocumentOcr, Fragment, Page
from backend.main import document_checklist


class DocumentChecklistTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "synthetic.pdf"
        data = b"%PDF-1.4 synthetic checklist fixture"
        self.path.write_bytes(data)
        self.sha256 = hashlib.sha256(data).hexdigest()

    def document(self, *pages, stale=False):
        ocr = DocumentOcr(
            source=self.path.name, sha256="0" * 64 if stale else self.sha256,
            pages=[Page(number=page, fragments=[
                Fragment(fragment_id=f"p{page}:l{number}", line=number, text=line)
                for number, line in enumerate(lines, start=1)
            ]) for page, lines in enumerate(pages, start=1)],
        )
        return Document(LibraryEntry(id="synthetic", title="Синтетический PDF", pdf=self.path), self.path, ocr)

    def checks(self, document, total_pages=1):
        with (
            patch("backend.checks.package_report.pdf_page_count", return_value=total_pages),
            patch("backend.checks.completeness.pdf_page_count", return_value=total_pages),
        ):
            report = build_document_checklist([document])
        return {row.id: row for row in report.documents[0].checks}

    def test_exact_checklist_and_requisites_have_evidence(self):
        rows = self.checks(self.document([
            "МИНИСТЕРСТВО ОБРАЗОВАНИЯ",
            "ПРИКАЗ",
            "от 5 марта 2026 г. № 123",
            "О мерах по организации работы",
            "В соответствии с Федеральным законом от 2 мая 2006 года N 59-ФЗ.",
            "Министерство вправе определить порядок.",
            "Документ подписан электронной подписью.",
            "Согласовано",
        ]))
        groups = {}
        for id, row in rows.items():
            groups.setdefault(row.group, []).append(id)
        self.assertEqual(list(groups.values()), [
            ["1.5", "1.6", "1.8", "1.9"], ["2.3", "2.9", "2.11", "2.12"],
            ["3.1", "3.2", "3.3", "3.7", "4", "5", "5.9"], ["6.1", "6.3", "6.14"],
            ["8.3", "9.17"], ["10.2", "10.3", "10.4"],
        ])
        for id in ("1.6", "1.8", "1.9", "2.3", "2.9", "2.11"):
            self.assertEqual(rows[id].status, "found", id)
            self.assertTrue(rows[id].evidence, id)
        self.assertEqual(rows["2.3"].match_count, 4)
        self.assertEqual(rows["1.5"].status, "needs_review")
        self.assertIn("59-ФЗ", rows["1.5"].evidence[0].quote)
        self.assertEqual(rows["1.6"].evidence[0].pdf_url, "/api/v1/library/synthetic/pdf#page=1")
        self.assertEqual(rows["9.17"].status, "verified")

    def test_incomplete_or_stale_ocr_requires_manual_review(self):
        lines = ["Комисия рассматривает заявления."]
        rows = self.checks(self.document(lines), total_pages=2)
        self.assertTrue(all(row.status == "needs_review" for row in rows.values()))
        self.assertIn("страницах 2", rows["3.1"].reason)
        self.assertEqual(rows["3.1"].evidence[0].quote, lines[0])
        self.assertNotIn("На каждой странице есть OCR-текст", rows["9.17"].reason)
        stale = self.checks(self.document(lines, stale=True))
        self.assertIn("для текущей версии", stale["9.17"].reason)
        self.assertEqual(stale["3.1"].evidence, [])

    def test_corrupted_identity_does_not_use_publisher_date(self):
        rows = self.checks(self.document([
            "Постановление администрации от",
            "30.11.2023 N 519-п",
            "(ред. от 01.01.2024)",
            "Об утверждении положения...",
            "Документ предоставлен КонсультантПлюс",
            "ПОСТАНОВЛЕНИЕ",
            "от ЗО ноября 2023 г. N 519-п",
            "Об утверждении положения",
            "В соответствии с приказом от 2 мая 2024 года N 51?2",
        ]))
        self.assertEqual(rows["2.3"].status, "needs_review")
        self.assertIn("дата и номер", rows["2.3"].reason)
        self.assertEqual(rows["1.6"].status, "needs_review")
        self.assertEqual(rows["3.1"].status, "not_found")

    def test_language_and_personal_data_candidates(self):
        rows = self.checks(self.document([
            "Комисия , согласно приказа, должна получить фидбэк.",
            "Здорово бы всё закончить в целях осуществления программы.",
            "При обращении используйте https://example.org/help и contact@example.org.",
            "СНИЛС: 000-000-000 00",
            "Раздел III. Приложения",
        ]))
        for id in ("3.1", "3.2", "3.3", "3.7", "4", "5", "8.3"):
            self.assertEqual(rows[id].status, "candidate", id)
        self.assertEqual(rows["4"].match_count, 1)
        self.assertIn("фидбэк", rows["4"].evidence[0].quote)
        self.assertEqual(rows["8.3"].match_count, 2)
        self.assertTrue(all(quote.quote.startswith("[Совпадение скрыто.") for quote in rows["8.3"].evidence))

    def test_content_candidates_have_evidence_for_both_sides(self):
        repeat = "В ответе указываются сведения об исполнителе и контактные данные подразделения."
        rows = self.checks(self.document(
            ["Раздел I", "1.1. " + repeat, "1.3. Комиссия рассматривает заявление без дополнительных документов.",
             "Размер выплаты за отчётный период составляет 500 рублей."],
            ["Раздел II", "2.1. " + repeat, "2.2. Комиссия не рассматривает заявление без дополнительных документов.",
             "Размер выплаты за отчётный период составляет 600 рублей."],
        ), total_pages=2)
        for id in ("5.9", "6.1", "6.3", "6.14"):
            self.assertEqual(rows[id].status, "candidate", id)
            self.assertEqual(rows[id].match_count, 1, id)
            self.assertEqual([quote.page for quote in rows[id].evidence], [1, 1] if id == "6.1" else [1, 2], id)

    def test_assignments_report_missing_fields_per_action(self):
        rows = self.checks(self.document([
            "1. Отделу кадров представить перечень до 15.04.2026.",
            "2. Подготовить доклад.",
            "Дата следующего заседания 16.04.2026.",
            "Поручение: собрать заявки.",
            "Ответственный: руководитель комиссии",
            "Срок исполнения: 20.04.2026",
        ]))
        self.assertEqual((rows["10.2"].status, rows["10.2"].match_count), ("found", 3))
        for id in ("10.3", "10.4"):
            self.assertEqual((rows[id].status, rows[id].match_count), ("needs_review", 2))
            self.assertIn("Подготовить доклад", rows[id].evidence[0].quote)

    def test_appendix_number_and_parent_are_checked_by_existing_engine(self):
        pages = (
            ["ПОСТАНОВЛЕНИЕ", "от 8 сентября 2021 г. № 42", "Утвердить Порядок согласно приложению № 1."],
            ["Приложение № 1 к постановлению № 42", "Порядок подачи заявления",
             "Используется форма согласно приложению № 1 к настоящему Порядку."],
            ["Приложение № 1 к Порядку подачи заявления", "Форма заявления"],
        )
        document = self.document(*pages)
        document = replace(document, entry=document.entry.model_copy(update={
            "number": "42", "date": date(2021, 9, 8), "appendix_check": Path("reviewed.json"),
        }))
        packet = {
            "sha256": self.sha256,
            "reviewed_pages": [1, 2, 3],
            "heading_inventory_complete": True,
            "references": [
                {"fragment_ids": ["p1:l3"], "parent_id": "act"},
                {"fragment_ids": ["p2:l3"], "parent_id": "p2:l1"},
            ],
            "headings": [
                {"fragment_ids": ["p2:l1", "p2:l2"], "parent_id": "act", "section_marker": "подачи заявления"},
                {"fragment_ids": ["p3:l1"], "parent_id": "p2:l1"},
            ],
            "proposal": {"matches": [
                {"reference_id": "p1:l3", "appendix_id": "p2:l1"},
                {"reference_id": "p2:l3", "appendix_id": "p3:l1"},
            ]},
        }
        packet_path = self.path.parent / document.entry.appendix_check
        packet_path.write_text(json.dumps(packet), encoding="utf-8")
        with patch.dict("os.environ", {"KANTKOD_LIBRARY": str(self.path.with_name("library.json"))}):
            confirmed = self.checks(document, total_pages=3)["2.12"]
            missing = replace(self.document(*pages[:2], ["Конец синтетического документа."]), entry=document.entry)
            packet["headings"].pop()
            packet["proposal"]["matches"].pop()
            packet["proposal"]["unmatched_reference_ids"] = ["p2:l3"]
            packet_path.write_text(json.dumps(packet), encoding="utf-8")
            absent = self.checks(missing, total_pages=3)["2.12"]
            uncovered = self.checks(missing, total_pages=4)["2.12"]
        self.assertEqual((confirmed.status, confirmed.match_count), ("verified", 2), confirmed.reason)
        self.assertEqual({source.page for source in confirmed.evidence}, {1, 2, 3})
        self.assertEqual(absent.status, "mismatch", absent.reason)
        self.assertIn("Проверены все 3 физические страницы", absent.reason)
        self.assertEqual(uncovered.status, "needs_review", uncovered.reason)
        ambiguous = self.checks(self.document(*pages[:2], ["Приложение № 1", "Форма заявления"]), total_pages=3)["2.12"]
        self.assertEqual(ambiguous.status, "needs_review")
        self.assertIn("подтвержд", ambiguous.reason)

    def test_api_deduplicates_ids_and_handles_invalid_requests(self):
        document = self.document(["Тестовый документ."])
        with (
            patch("backend.main.read_library", return_value={"synthetic": document}),
            patch("backend.checks.package_report.pdf_page_count", return_value=1),
            patch("backend.checks.completeness.pdf_page_count", return_value=1),
        ):
            response = document_checklist(ChecklistRequest(document_ids=["synthetic", "synthetic"]))
            self.assertEqual(len(response.documents), 1)
            with self.assertRaises(ValidationError):
                ChecklistRequest(document_ids=[])
            with self.assertRaises(HTTPException) as missing:
                document_checklist(ChecklistRequest(document_ids=["unknown"]))
            self.assertEqual(missing.exception.status_code, 404)


if __name__ == "__main__":
    unittest.main()
