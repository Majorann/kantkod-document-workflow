import unittest
from pathlib import Path
from unittest.mock import patch

from .. import deepseek
from .document_chat import ChatRequest, chat
from .library import Document, LibraryEntry
from .ocr import DocumentOcr, Fragment, Page


class DocumentChatTest(unittest.TestCase):
    def setUp(self):
        path = Path("synthetic.pdf")
        entry = LibraryEntry(id="synthetic", title="Синтетический документ", pdf=path,
                             approved_fragment_ids={"p1-l1", "p1-l3"})
        page = Page(number=1, fragments=[
            Fragment(fragment_id="p1-l1", line=1, text="Срок — пять дней."),
            Fragment(fragment_id="p1-l2", line=2, text="Строка без разрешения."),
            Fragment(fragment_id="p1-l3", line=3, text="Отчёт сдаётся в канцелярию."),
        ])
        self.document = Document(entry, path, DocumentOcr(source=path.name, sha256="", pages=[page]))
        self.request = ChatRequest(question="Какой срок?", previous_questions=["Куда сдаётся отчёт?"])
        settings = patch.dict("os.environ", {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true"})
        settings.start()
        self.addCleanup(settings.stop)

    @patch.object(deepseek, "request_json")
    def test_artifact_with_verified_sources_and_internal_suggestions(self, provider):
        source_id = "synthetic:p1-l1:1"
        provider.return_value = deepseek.ModelResponse(mock=False, data={
            "markdown": "Срок — **пять дней**.",
            "citations": [{"fragment_id": source_id, "quote": "Срок — пять дней."}],
            "artifact": {"kind": "checklist", "title": "Срок", "markdown": "- [ ] Сдать через пять дней."},
            "actions": [
                {"kind": "source", "fragment_id": source_id},
                {"kind": "source", "fragment_id": "synthetic:p1-l3:3"},
                {"kind": "tab", "tab": "unknown"},
                {"kind": "follow_up", "question": "Куда сдаётся отчёт?"},
            ],
        })
        reply = chat(self.document, self.request)
        self.assertEqual(reply.mode, "deepseek")
        self.assertEqual(reply.artifact.kind, "checklist")
        self.assertEqual(reply.evidence[0].page, 1)
        self.assertEqual([action.kind for action in reply.actions], ["source", "follow_up"])
        fragments = provider.call_args.args[0]
        self.assertEqual([span.fragment_id for span in fragments], [source_id, "synthetic:p1-l3:3"])
        self.assertTrue(all("Строка без разрешения" not in span.text for span in fragments))
        self.assertEqual(provider.call_args.kwargs["previous_questions"], ("Куда сдаётся отчёт?",))

    @patch.object(deepseek, "request_json")
    def test_rejects_mismatched_citation_and_uses_local_search(self, provider):
        provider.return_value = deepseek.ModelResponse(mock=False, data={
            "markdown": "Срок — десять дней.",
            "citations": [{"fragment_id": "synthetic:p1-l1:1", "quote": "Срок — десять дней."}],
        })
        reply = chat(self.document, self.request)
        self.assertEqual(reply.mode, "local")
        self.assertIn("Цитата DeepSeek не совпала", reply.message)
        self.assertIsNone(reply.markdown)

    @patch.object(deepseek, "request_json")
    def test_unapproved_transfer_stays_local(self, provider):
        with patch.dict("os.environ", {"DEEPSEEK_DATA_TRANSFER_APPROVED": "false"}):
            self.assertEqual(chat(self.document, self.request).mode, "local")
        provider.assert_not_called()

    @patch.object(deepseek, "request_json", side_effect=deepseek.ModelUnavailable)
    def test_provider_failure_stays_local(self, provider):
        reply = chat(self.document, self.request)
        self.assertEqual(reply.mode, "local")
        self.assertIn("DeepSeek недоступен", reply.message)
