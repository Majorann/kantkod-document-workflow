import json
import os
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from backend import deepseek, main

from .document_chat import CaseChatRequest
from .filing import CaseAssignment, CaseCreate, CaseSettings, assigned_case
from .library import Document, LibraryEntry
from .ocr import DocumentOcr, Fragment, Page


class CaseProjectTest(unittest.TestCase):
    def setUp(self):
        fixtures = TemporaryDirectory()
        self.addCleanup(fixtures.cleanup)
        root = Path(fixtures.name)
        self.presets = root / "nomenclature.json"
        self.presets.write_text(json.dumps([
            {"id": "preset", "index": "01-01", "title": "Синтетическое дело", "retention": "5 лет"},
        ]), encoding="utf-8")
        settings = patch.dict(os.environ, {
            "KANTKOD_LIBRARY": str(root / "library.json"),
            "DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
        })
        settings.start()
        self.addCleanup(settings.stop)
        self.documents = {
            doc_id: self.make_document(doc_id, text)
            for doc_id, text in (("inside", "Срок — пять дней."), ("outside", "Срок — десять дней."))
        }
        library = patch.object(main, "library_or_error", return_value=self.documents)
        library.start()
        self.addCleanup(library.stop)

    @staticmethod
    def make_document(doc_id, text):
        path = Path(f"{doc_id}.pdf")
        entry = LibraryEntry(id=doc_id, title=f"Синтетический PDF {doc_id}", pdf=path, approved_fragment_ids={"f1"})
        ocr = DocumentOcr(source=path.name, sha256="", pages=[Page(number=1, fragments=[
            Fragment(fragment_id="f1", line=1, text=text),
            Fragment(fragment_id="f2", line=2, text="Строка без разрешения."),
        ])])
        return Document(entry, path, ocr)

    def test_create_rename_and_move_document(self):
        item = main.add_case(CaseCreate(title="Проверка", index="01-02", retention="5 лет", instructions="Кратко"))
        main.file_document("inside", CaseAssignment(case_id="preset"))
        main.file_document("inside", CaseAssignment(case_id=item.id))
        main.save_case_settings(item.id, CaseSettings(title="Новое название", instructions="Ответ в таблице"))
        groups = {case.id: case for case in main.list_cases()}
        self.assertEqual(groups["preset"].documents, [])
        self.assertEqual([document.id for document in groups[item.id].documents], ["inside"])
        self.assertEqual((groups[item.id].title, groups[item.id].index), ("Новое название", "01-02"))
        self.assertEqual(assigned_case(self.documents["inside"]), item.id)
        self.assertEqual(main.get_case_settings(item.id).instructions, "Ответ в таблице")
        self.assertEqual(json.loads(self.presets.read_text(encoding="utf-8"))[0]["title"], "Синтетическое дело")

    @patch.object(deepseek, "request_json")
    def test_case_chat_uses_scoped_and_approved_sources_with_opt_in(self, provider):
        main.save_case_settings("preset", CaseSettings(title="Тест", instructions="Ответ в таблице"))
        main.file_document("inside", CaseAssignment(case_id="preset"))
        question = CaseChatRequest(question="Какой срок?")
        self.assertEqual(main.case_chat("preset", question).mode, "local")
        provider.assert_not_called()

        provider.return_value = deepseek.ModelResponse(mock=False, data={
            "markdown": "Срок — пять дней.",
            "citations": [{"fragment_id": "inside:f1:1", "quote": "Срок — пять дней."}],
        })
        reply = main.case_chat("preset", question.model_copy(update={"allow_model": True}))
        self.assertEqual(reply.mode, "deepseek")
        self.assertEqual([span.document_id for span in reply.evidence], ["inside"])
        self.assertEqual(provider.call_args.kwargs["case_instructions"], "Ответ в таблице")
        self.assertEqual([span.fragment_id for span in provider.call_args.args[0]], ["inside:f1:1"])
