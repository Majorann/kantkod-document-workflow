import json
import os
import unittest
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi import HTTPException

from backend import deepseek, main

from .library import Document, LibraryEntry
from .ocr import DocumentOcr, Fragment, Page
from .rubric_classification import AutoRubricRequest
from .rubrics import RubricTitle, create_rubric, list_groups, set_rubric


class AutoRubricTest(unittest.TestCase):
    text = "Субсидии предоставляются семьям с детьми."

    def setUp(self):
        fixtures = ExitStack()
        self.addCleanup(fixtures.close)
        root = Path(fixtures.enter_context(TemporaryDirectory()))
        fixtures.enter_context(patch.dict(os.environ, {
            "KANTKOD_LIBRARY": str(root / "library.json"),
            "DEEPSEEK_MODE": "live",
            "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
            "DEEPSEEK_API_KEY": "synthetic-test-key",
        }))
        self.documents = {
            doc_id: self.document(doc_id, approved=doc_id != "unapproved")
            for doc_id in ("first", "second", "unapproved")
        }
        fixtures.enter_context(patch.object(main, "library_or_error", return_value=self.documents))
        self.page_count = fixtures.enter_context(patch("backend.core.rubric_classification.pdf_page_count", return_value=1))
        self.provider = fixtures.enter_context(patch.object(deepseek, "request_json"))
        self.request = AutoRubricRequest(allow_model=True)

    def document(self, document_id, *, approved):
        path = Path(document_id + ".pdf")
        entry = LibraryEntry(id=document_id, title=document_id, pdf=path,
                             approved_fragment_ids={"f1"} if approved else set())
        ocr = DocumentOcr(source=path.name, sha256="", pages=[Page(number=1, fragments=[
            Fragment(fragment_id="f1", line=1, text=self.text),
            Fragment(fragment_id="f2", line=2, text="Эта строка не согласована для передачи."),
        ])])
        return Document(entry, path, ocr)

    def reply(self, doc_id, target, quote=None):
        return deepseek.ModelResponse(mock=False, data={
            **target, "citation": {"fragment_id": f"{doc_id}:f1:1", "quote": quote or self.text},
        })

    def groups(self):
        return list_groups(set(self.documents))

    def expect_failure(self, document_id, status_code, message, request=None):
        with self.assertRaises(HTTPException) as raised:
            main.auto_assign_rubric(document_id, self.request if request is None else request)
        self.assertEqual(raised.exception.status_code, status_code)
        self.assertIn(message, raised.exception.detail)

    def test_creates_then_assigns_existing_rubric_using_only_approved_text(self):
        self.provider.return_value = self.reply("first", {"title": "Поддержка семей"})
        first = main.auto_assign_rubric("first", self.request)
        args, kwargs = self.provider.call_args
        self.assertEqual([fragment.text for fragment in args[0]], [self.text])
        self.assertEqual(kwargs["approved_fragment_ids"], frozenset({"first:f1:1"}))
        self.assertEqual(json.loads(kwargs["question"]), {})

        self.provider.return_value = self.reply("second", {"rubric_id": first.id})
        second = main.auto_assign_rubric("second", self.request)
        self.assertEqual(first.id, second.id)
        self.assertEqual(json.loads(self.provider.call_args.kwargs["question"]), {first.id: "Поддержка семей"})
        self.assertEqual([(item.title, item.document_ids) for item in self.groups()], [
            ("Поддержка семей", ["first", "second"]),
        ])
        self.assertEqual(main.auto_assign_rubric("first", self.request).id, first.id)
        self.assertEqual(self.provider.call_count, 2)

    def test_new_title_reuses_existing_normalized_name(self):
        existing = create_rubric(RubricTitle(title="Поддержка семей"))
        self.provider.return_value = self.reply("first", {"title": "ПОДДЕРЖКА  СЕМЕЙ!"})
        result = main.auto_assign_rubric("first", self.request)
        self.assertEqual(result.id, existing.id)
        self.assertEqual(len(self.groups()), 1)

    def test_requires_confirmation_approved_text_complete_ocr_and_live_mode(self):
        self.expect_failure("first", 403, "Подтвердите", AutoRubricRequest())
        self.expect_failure("unapproved", 409, "нет согласованных выдержек")
        self.page_count.return_value = 2
        self.expect_failure("first", 409, "Неполный OCR")
        with patch.dict(os.environ, {"DEEPSEEK_MODE": "mock"}):
            self.expect_failure("first", 503, "режиме live")
        self.provider.assert_not_called()
        self.assertEqual(self.groups(), [])

    def test_invalid_citation_unknown_rubric_and_no_answer_leave_document_unassigned(self):
        self.provider.return_value = self.reply("first", {"title": "Льготы"}, "Такой цитаты нет")
        self.expect_failure("first", 409, "Цитата DeepSeek не совпадает")
        self.provider.return_value = self.reply("first", {"rubric_id": "unknown"})
        self.expect_failure("first", 409, "одну подходящую рубрику")
        self.provider.return_value = deepseek.ModelResponse(mock=False, data={"no_answer": True})
        self.expect_failure("first", 409, "не смог обосновать")
        self.assertEqual(self.groups(), [])

    def test_manual_assignment_during_model_request_wins_without_creating_a_rubric(self):
        manual = create_rubric(RubricTitle(title="Ручная рубрика"))

        def finish_after_manual_assignment(*args, **kwargs):
            set_rubric("first", manual.id)
            return self.reply("first", {"title": "Поддержка семей"})

        self.provider.side_effect = finish_after_manual_assignment
        result = main.auto_assign_rubric("first", self.request)
        self.assertEqual(result.id, manual.id)
        self.assertEqual(len(self.groups()), 1)
