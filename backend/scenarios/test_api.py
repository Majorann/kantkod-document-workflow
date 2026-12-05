"""ASGI acceptance tests with synthetic originals and a stubbed DeepSeek transport."""

import base64
import hashlib
import json
import os
import time
import unittest
from contextlib import closing
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from unittest.mock import patch
from xml.sax.saxutils import escape
from zipfile import ZipFile

import pypdfium2 as pdfium
from fastapi.testclient import TestClient

from backend import deepseek, main
from backend.checks.package_report import AMENDED_ACT_LABEL
from backend.checks import test_package_report
from backend.core.library import get_library
from backend.scenarios.office import P, R, S, W

API = "/api/v1/scenarios"
REVISION_HEADER = "Приказ Управления делопроизводства от 5 марта 2025 г. № 11"
SYNTHETIC_PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZsAAAAASUVORK5CYII="
)


def xml_namespace(value):
    return value[1:-1]


def office_zip(parts):
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        for name, value in parts.items():
            archive.writestr(name, value)
    return data.getvalue()


def word(text):
    return office_zip({
        "word/document.xml": (
            f'<w:document xmlns:w="{xml_namespace(W)}"><w:body>'
            '<w:p><w:pPr><w:pStyle w:val="heading-local"/></w:pPr><w:r><w:t>Регламент</w:t></w:r></w:p>'
            f'<w:tbl><w:tr><w:tc><w:p><w:r><w:t>{text}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
            '</w:body></w:document>'
        ),
        "word/styles.xml": (
            f'<w:styles xmlns:w="{xml_namespace(W)}"><w:style w:type="paragraph" w:styleId="heading-local">'
            '<w:name w:val="Заголовок 1"/></w:style></w:styles>'
        ),
    })


def word_paragraphs(*paragraphs, extra=""):
    body = "".join(f"<w:p><w:r><w:t>{escape(text)}</w:t></w:r></w:p>" for text in paragraphs)
    return office_zip({
        "word/document.xml": f'<w:document xmlns:w="{xml_namespace(W)}"><w:body>{body}{extra}</w:body></w:document>',
    })


def workbook():
    rel = xml_namespace(P)
    sheet = xml_namespace(S)
    relationships = xml_namespace(R)
    return office_zip({
        "xl/workbook.xml": (
            f'<workbook xmlns="{sheet}" xmlns:r="{relationships}"><sheets>'
            '<sheet name="Сроки" r:id="rId1"/></sheets></workbook>'
        ),
        "xl/_rels/workbook.xml.rels": (
            f'<Relationships xmlns="{rel}"><Relationship Id="rId1" Type="{relationships}/worksheet"'
            ' Target="worksheets/sheet1.xml"/></Relationships>'
        ),
        "xl/worksheets/sheet1.xml": (
            f'<worksheet xmlns="{sheet}" xmlns:r="{relationships}"><sheetData><row r="2">'
            '<c r="A2" t="inlineStr"><is><t>Предельный срок</t></is></c>'
            '<c r="B2"><f>10+5</f><v>15</v></c><c r="C2"><f>WEBSERVICE("https://unused.invalid")</f></c>'
            '</row></sheetData><tableParts><tablePart r:id="tab"/></tableParts></worksheet>'
        ),
        "xl/worksheets/_rels/sheet1.xml.rels": (
            f'<Relationships xmlns="{rel}"><Relationship Id="tab" Type="{relationships}/table"'
            ' Target="../tables/table1.xml"/></Relationships>'
        ),
        "xl/tables/table1.xml": f'<table xmlns="{sheet}" displayName="СрокиОтвета" ref="A2:C2"/>',
    })


def blank_pdf(path, page_count):
    with closing(pdfium.PdfDocument.new()) as document:
        for _ in range(page_count):
            with closing(document.new_page(200, 200)):
                pass
        document.save(path)


class ScenarioApiTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.manifest = self.root / "library.json"
        self.entries = []
        self.environment = patch.dict(os.environ, {
            "KANTKOD_LIBRARY": str(self.manifest), "DEEPSEEK_MODE": "mock",
            "DEEPSEEK_DATA_TRANSFER_APPROVED": "false", "DEEPSEEK_API_KEY": "",
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)
        get_library.cache_clear()
        self.addCleanup(get_library.cache_clear)
        self.client = TestClient(main.app)
        self.addCleanup(self.client.close)

    def json(self, method, path, status=200, **kwargs):
        response = self.client.request(method, API + path, **kwargs)
        self.assertEqual(response.status_code, status, response.text)
        return response.json()

    def upload(self, filename, data):
        return self.json("POST", "/documents", 201, params={"filename": filename}, content=data)

    def test_routes_without_tags_and_keeps_model_opt_in(self):
        examples = {
            "В какой срок нужно ответить?": "search",
            "Кратко расскажи, что важного в документах": "summary",
            "Какие сроки указаны и что нужно сверить?": "consultation",
            "Какие бумаги забыли приложить?": "package",
            "Нужно ли обновить инструкцию после изменения срока в новой редакции?": "change_impact",
            "Вычитай документ": "spelling",
            "Проверь документ целиком на противоречия и ошибки": "full_ai",
        }
        for query, operation in examples.items():
            with self.subTest(operation=operation):
                result = self.json("POST", "/route", json={"query": query, "formats": ["pdf"]})
                self.assertEqual(result, {"scenario_id": operation, "method": "local", "uncertain": False})

        payload = {"query": "Расскажи самое важное", "formats": ["pdf"]}
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "test-key"}
        reply = deepseek.ModelResponse(mock=False, data={"scenario_id": "summary"})
        with patch.dict(os.environ, env), patch("backend.deepseek.request_scenario_draft", return_value=reply) as provider:
            local = self.json("POST", "/route", json=payload)
            self.assertTrue(local["uncertain"])
            provider.assert_not_called()
            routed = self.json("POST", "/route", json={**payload, "approved": True})
            self.assertEqual(routed, {"scenario_id": "summary", "method": "deepseek", "uncertain": False})
            self.assertEqual(provider.call_args.args[0], payload["query"])
            self.assertTrue(all(entry["examples"] for entry in provider.call_args.args[1]))

    def test_questions_without_attachments_do_not_search_library(self):
        examples = ("Отличия 44 фз и второй", "Что такое открытый конкурс?", "№ 655", "Найди приказ № 482")
        for query in examples:
            with self.subTest(query=query):
                result = self.json("POST", "/route", json={"query": query, "formats": []})
                self.assertEqual(result, {"scenario_id": "chat", "method": "local", "uncertain": False})

    def test_chat_requires_consent_and_sends_only_messages(self):
        messages = [{"role": "user", "content": "Назови число после четырёх."}]
        env = {
            "DEEPSEEK_MODE": "live", "DEEPSEEK_API_KEY": "test-key",
            "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
        }
        with patch("backend.deepseek._completion", return_value={"content": "Пять."}) as transport:
            self.json("POST", "/chat", 503, json={"approved": True, "messages": messages})
            with patch.dict(os.environ, env):
                self.json("POST", "/chat", 403, json={"approved": False, "messages": messages})
                self.json("POST", "/chat", 422, json={
                    "approved": True, "messages": messages, "document_ids": ["private"],
                })
                transport.assert_not_called()
                self.assertEqual(self.json("POST", "/chat", json={
                    "approved": True, "messages": messages,
                }), {"text": "Пять."})
                self.assertEqual(transport.call_args.args[0]["messages"][1:], messages)
                transport.return_value = {"content": " "}
                self.json("POST", "/chat", 502, json={"approved": True, "messages": messages})

    def pdf(self, doc_id, pages, total_pages=None):
        path = self.root / f"{doc_id}.pdf"
        blank_pdf(path, total_pages or len(pages))
        ocr = {
            "source": path.name, "engine": "synthetic", "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
            "pages": [{
                "number": page, "fragments": [
                    {"fragment_id": f"{doc_id}-{page}-{line}", "line": line, "text": value}
                    for line, value in enumerate(lines, 1)
                ],
            } for page, lines in enumerate(pages, 1)],
        }
        ocr_path = self.root / f"{doc_id}.ocr.json"
        ocr_path.write_text(json.dumps(ocr, ensure_ascii=False), encoding="utf-8")
        self.entries.append({"id": doc_id, "title": doc_id, "pdf": path.name, "ocr": ocr_path.name})
        self.manifest.write_text(json.dumps(self.entries, ensure_ascii=False), encoding="utf-8")
        get_library.cache_clear()
        return path

    def start(self, **payload):
        return self.json("POST", "/runs", 202, json=payload)["id"]

    def wait(self, run_id):
        until = time.monotonic() + 8
        while time.monotonic() < until:
            run = self.json("GET", f"/runs/{run_id}")
            if run["state"] in ("completed", "cancelled", "failed"):
                return run
            time.sleep(.015)
        self.fail(f"Run {run_id} did not finish")

    def result(self, **payload):
        run = self.wait(self.start(**payload))
        self.assertEqual(run["state"], "completed", run)
        return run["result"]

    def test_txt_and_markdown_work_in_file_search_summary_and_consultation(self):
        txt = "Приложение\r\n\r\nПорядок устанавливает срок в 15 календарных дней."
        md = "# Правила\n\nПорядок устанавливает срок в 20 календарных дней."
        first = self.upload("Порядок.txt", txt.encode("utf-16"))
        second = self.upload("Правила.md", md.encode("utf-8-sig"))
        ids = [first["id"], second["id"]]
        for scenario in ("search", "summary", "consultation"):
            with self.subTest(scenario=scenario):
                result = self.result(scenario_id=scenario, document_ids=ids, query="Какой срок устанавливает порядок?")
                excerpts = [source for source in result["sources"] if "календарных дней" in source["quote"]]
                self.assertEqual({source["document_id"] for source in excerpts}, set(ids))
                for source in excerpts:
                    self.assertEqual(source["location"], {"kind": "text", "line": 3, "column": 1})
                    self.assertEqual(self.client.get(source["original_url"]).status_code, 200)
        self.json("POST", "/documents", 422, params={"filename": "binary.txt"}, content=b"\x00\x01")
        self.json("POST", "/documents", 415, params={"filename": "invalid.png"}, content=b"not an image")

    def test_image_local_ocr_has_original_and_citable_recognized_lines(self):
        with patch("backend.scenarios.plain_files.recognize_image", return_value=[
            "Порядок рассмотрения", "Срок ответа составляет тридцать дней.",
        ]) as local:
            doc = self.upload("Скан.png", SYNTHETIC_PNG)
        local.assert_called_once()
        self.assertEqual(doc["image_ocr"]["state"], "ready")
        original = self.client.get(doc["original_url"])
        self.assertEqual(original.content, SYNTHETIC_PNG)
        self.assertEqual(original.headers["content-type"], "image/png")
        self.assertTrue(original.headers["content-disposition"].startswith("inline"))
        result = self.result(document_ids=[doc["id"]], query="Какой срок ответа?")
        source = next(item for item in result["sources"] if "тридцать" in item["quote"])
        self.assertEqual(source["location"], {"kind": "image", "line": 2, "column": 1, "engine": "windows"})
        self.assertEqual(source["origin"], "ocr")

    def test_image_cloud_ocr_requires_current_version_and_explicit_consent(self):
        with patch("backend.scenarios.plain_files.recognize_image", return_value=[]):
            doc = self.upload("Скан.png", SYNTHETIC_PNG)
        endpoint = f'/documents/{doc["id"]}/image-ocr'
        consent = {"approved": True, "version": doc["version"]}
        self.assertEqual(doc["image_ocr"]["state"], "empty")
        sample = {"page_count": 1, "pages": [{
            "index": 0, "finish_reason": "length",
            "text": "<｜ref｜>Срок ответа составляет сорок дней.<｜/ref｜><｜box｜>[[1,2,3,4]]<｜/box｜>",
        }]}
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "mock-key"}
        with patch("backend.deepseek._post", return_value=sample) as transport:
            self.json("POST", endpoint, 503, json=consent)
            with patch.dict(os.environ, env):
                self.json("POST", endpoint, 403, json={**consent, "approved": False})
                self.json("POST", endpoint, 409, json={**consent, "version": "0" * 64})
                transport.assert_not_called()
                recognized = self.json("POST", endpoint, json=consent)
                self.json("POST", endpoint, json=consent)
        transport.assert_called_once()
        path, wire, content_type = transport.call_args.args
        self.assertEqual(path, "/v1/tools/ocr")
        self.assertIn(SYNTHETIC_PNG, wire)
        self.assertIn(b"filename=\"image.png\"", wire)
        self.assertIn(b"text_recognition", wire)
        self.assertTrue(content_type.startswith("multipart/form-data; boundary="))
        self.assertEqual(recognized["image_ocr"]["state"], "partial")
        result = self.result(document_ids=[doc["id"]], query="Какой срок ответа?")
        source, = result["sources"]
        self.assertEqual(source["quote"], "Срок ответа составляет сорок дней.")
        self.assertEqual(source["location"]["engine"], "deepseek")
        self.assertEqual(result["coverage"][0]["documents"][0]["state"], "partial")

    def test_deadline_search_uses_act_header_and_cites_the_complete_clause(self):
        def clause(days, appeal="первичное"):
            return [f"1. Отдел готовит ответ на {appeal} обращение в течение {days} календарных дней со дня",
                    "регистрации обращения."]

        self.pdf("memo", [["СЛУЖЕБНАЯ ЗАПИСКА № 8 от 22 марта 2027 года",
                           "Тема: согласование порядка № 101 от 15 марта 2027 года.",
                           "Записка не изменяет срок подготовки ответа."]])
        self.pdf("order", [["УЧЕБНЫЙ ПОРЯДОК № 101 от 15 марта 2027 года", *clause(10)],
                           ["4. Для обращений, поступивших повторно, отдел готовит ответ в течение",
                            "20 календарных дней со дня регистрации."]])
        self.pdf("earlier", [["ПОРЯДОК № 101 от 15 марта 2026 года", *clause(30)]])
        self.pdf("instruction", [["ИНСТРУКЦИЯ № 44 от 20 марта 2027 года", *clause(15)]])
        ids = ["memo", "order", "earlier", "instruction"]
        cases = [
            ("Какой срок установлен порядком № 101 от 15 марта 2027 года для первичного обращения?", [], "order", 10, 1),
            ("Какой срок ответа на повторное обращение?", ["order"], "order", 20, 2),
            ("Найди порядок №101 за 2026 год", [], "earlier", 30, 1),
            ("Какой срок для первичного обращения?", ["instruction"], "instruction", 15, 1),
        ]
        for query, mentions, document, days, page in cases:
            with self.subTest(query=query):
                result = self.result(scenario_id="search", query=query, document_ids=ids, mention_ids=mentions)
                self.assertIn(f"{days} календарных дней", result["operations"][0]["summary"])
                self.assertEqual(result["findings"][0]["code"], "verified_reply_deadline")
                source = result["sources"][0]
                self.assertEqual((source["document_id"], source["location"]["page"]), (document, page))
                self.assertIn("\n", source["quote"])
                self.assertTrue(source["quote"].endswith("."))

        ambiguous = self.result(scenario_id="search", query="Какой срок для первичного обращения по порядку № 101?",
                                document_ids=ids)
        self.assertEqual(ambiguous["findings"][0]["status"], "needs_review")
        comparison = self.result(scenario_id="consultation", query="Какие сроки установлены для первичного обращения?",
                                 document_ids=ids)
        self.assertEqual({source["document_id"] for source in comparison["sources"]}, {"order", "earlier", "instruction"})

    def test_deadline_search_sends_only_the_selected_complete_clause(self):
        for doc_id, days in [("order", 10), ("instruction", 15)]:
            self.pdf(doc_id, [[f"1. Отдел готовит ответ на первичное обращение в течение {days} календарных дней со дня",
                               "регистрации обращения."]])
        self.pdf("memo", [["Служебная записка о согласовании проекта."]])
        args = {
            "scenario_id": "search", "document_ids": ["order", "instruction", "memo"],
            "query": "Какие сроки установлены для первичного обращения и какие документы нужно сверить?",
        }
        local = self.result(**args)
        summary = local["operations"][0]["summary"]
        self.assertIn("«order», «instruction»", summary)
        self.assertNotIn("«memo»", summary)
        source = next(item for item in local["sources"] if item["document_id"] == "order")
        self.assertIn("\n", source["quote"])
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        reply = deepseek.ModelResponse(mock=False, data={"citations": [
            {"fragment_id": source["id"], "quote": source["quote"]},
        ]})
        with patch.dict(os.environ, env), patch("backend.deepseek._request", return_value=reply) as transport:
            result = self.result(**args, permissions={"allow_model": True, "excerpt_ids": [source["id"]]})
            self.assertEqual(result["ai"][0]["state"], "completed")
            transmitted, = transport.call_args.args[0]["fragments"]
            self.assertEqual(transmitted["fragment_id"], source["id"])
            self.assertEqual(json.loads(transmitted["text"])["text"], source["quote"])
            self.assertEqual(result["sources"], [source])

            transport.reset_mock()
            rejected = self.result(**args, permissions={"allow_model": True, "excerpt_ids": ["0" * 64]})
            self.assertEqual(rejected["ai"][0]["state"], "declined")
            transport.assert_not_called()

    def test_assisted_search_uses_public_query_only_when_model_needs_web(self):
        order = self.upload("Порядок.docx", word_paragraphs("Срок ответа составляет 10 дней."))
        instruction = self.upload("Инструкция.docx", word_paragraphs("Срок ответа составляет 15 дней."))
        args = {
            "scenario_id": "consultation", "document_ids": [order["id"], instruction["id"]],
            "query": "Сопоставь внутренние сроки ответа.", "public_query": "Какая редакция публичного акта действует?",
        }
        sources = self.result(**{**args, "public_query": ""})["sources"]
        permissions = {"allow_model": True, "allow_web": True, "excerpt_ids": [source["id"] for source in sources]}
        answer = {
            "summary": "В документах указаны разные сроки, 10 и 15 дней.",
            "citations": [{"fragment_id": source["id"], "quote": source["quote"]} for source in sources],
            "needs_web": False,
        }
        content = "Опубликован акт."
        public = {
            "content": content,
            "annotations": [{"type": "url_citation", "url_citation": {
                "url": "https://example.test/act", "title": "Публикация", "start_index": 0, "end_index": len(content),
            }}],
            "server_tool_calls": [{"calls": [{"type": "deepseek_web_search", "status": "completed"}]}],
        }
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._completion") as transport:
            transport.return_value = {"content": json.dumps(answer)}
            local = self.result(**args, permissions=permissions)
            transport.assert_called_once()
            finding, = local["findings"]
            self.assertEqual(finding["code"], "ai_search")
            self.assertEqual(finding["status"], "potential")
            self.assertEqual(set(finding["source_ids"]), set(permissions["excerpt_ids"]))
            self.assertEqual(local["web_status"], "not_used")
            self.assertNotIn("tools", transport.call_args.args[0])

            transport.reset_mock()
            transport.side_effect = [{"content": json.dumps({**answer, "needs_web": True})}, public]
            researched = self.result(**args, permissions=permissions)
            self.assertEqual(transport.call_count, 2)
            self.assertEqual(researched["web_status"], "cited")
            web_request = transport.call_args.args[0]
            self.assertEqual(web_request["messages"][-1]["content"], args["public_query"])
            self.assertNotIn(args["query"], str(web_request))
            self.assertNotIn(order["id"], str(web_request))

            transport.side_effect = None
            transport.return_value = {"content": "Получится пять."}
            reasoning = self.result(scenario_id="consultation", public_query="Сложи два и три.",
                                    permissions={"allow_model": True, "allow_web": True})
            self.assertEqual(reasoning["web_status"], "not_used")
            self.assertEqual(reasoning["findings"][0]["detail"], "Получится пять.")
            self.assertIn("Получится пять", reasoning["markdown"])

    def test_deadline_comparison_cites_conditional_heading_separately(self):
        before, after, instruction = "old-conditional", "new-conditional", "instruction-conditional"
        text = "1. Отдел готовит ответ на первичное обращение в течение 15 календарных дней со дня регистрации."
        self.pdf(before, [[text]])
        self.pdf(instruction, [[text]])
        self.pdf(after, [["Учебная новая редакция", "Если требуется межведомственный запрос:",
                          "1. Отдел готовит ответ на первичное обращение в течение 10 календарных дней со дня регистрации."]])
        result = self.result(scenario_id="change_impact", document_ids=[before, after, instruction],
                             change_impact={"old_revision_id": before, "new_revision_id": after, "instruction_id": instruction})
        self.assertEqual(result["findings"][0]["code"], "change_impact_needs_review")
        self.assertTrue(any("межведомственный запрос" in source["quote"] for source in result["sources"]))

    def test_scoped_search_same_titles_and_safe_source(self):
        first = self.upload("Инструкция.docx", word(
            "Срок ответа 15 дней. &lt;img src=x onerror=alert(1)&gt; [click](https://bad.invalid)"
        ))
        second = self.upload("Инструкция.docx", word("Срок ответа 30 дней."))
        ids = [first["id"], second["id"]]
        self.assertNotEqual(*ids)
        hints = self.json("POST", "/attachments", json={"document_ids": [first["id"]]})
        self.assertEqual([item["id"] for item in hints], [first["id"]])
        self.assertEqual(hints[0]["mention"], first["mention"])
        heading = self.result(document_ids=[first["id"]], query="Регламент")["sources"][0]
        self.assertEqual(heading["location"]["element"], "heading")
        with patch("backend.deepseek._request") as model:
            one = self.result(document_ids=ids, query=f"Какой срок ответа указан в {first['mention']}?",
                              permissions={"allow_model": True})
            both = self.result(document_ids=ids, query="Какой срок ответа?")
            multiple = self.result(document_ids=ids, mention_ids=ids, query="Срок ответа в @Инструкция")
            model.assert_not_called()
        self.assertEqual({source["document_id"] for source in one["sources"]}, {ids[0]})
        for result in (both, multiple):
            self.assertEqual({source["document_id"] for source in result["sources"]}, set(ids))
        self.assertNotIn("<img", one["markdown"])
        self.assertNotIn("](https://bad.invalid)", one["markdown"])
        source = one["sources"][0]
        self.assertEqual(source["location"]["element"], "table_cell")
        self.assertIsNone(source["pdf_url"])
        self.assertEqual(self.client.get(source["original_url"]).status_code, 200)
        for payload, code in (
            ({"document_ids": ids, "query": "Какой срок @{unknown}?"}, 422),
            ({"document_ids": ids, "query": "Срок @{bad/id}"}, 422),
            ({"document_ids": ids, "query": "Срок @123"}, 422),
            ({"document_ids": ["unknown"], "query": "Срок?"}, 404),
            ({"document_ids": ids, "query": "Срок в @Инструкция?"}, 422),
        ):
            self.json("POST", "/runs", code, json=payload)
        empty = self.result(query="Срок?")
        self.assertFalse(empty["sources"])
        self.assertIn("Прикрепите", empty["summary"])

    def test_consultation_mention_blocks_web_and_checks_file_quote(self):
        first = self.upload("Инструкция.docx", word("Срок ответа 15 дней."))
        second = self.upload("Инструкция.docx", word("Срок ответа 30 дней."))
        args = {
            "scenario_id": "consultation", "document_ids": [first["id"], second["id"]],
            "query": f"Срок ответа в {first['mention']}?",
            "public_query": "What is the height of the Eiffel Tower?",
            "permissions": {"allow_web": True},
        }
        local = self.result(**args)
        source, = [item for item in local["sources"] if "15 дней" in item["quote"]]
        self.assertIn(source["original_url"], local["markdown"])
        self.assertEqual(source["document_id"], first["id"])
        self.assertEqual(local["web_status"], "not_used")
        args["permissions"].update(allow_model=True, excerpt_ids=[source["id"]])
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._completion") as transport:
            transport.return_value = {"reasoning_content": "private reasoning", "content": json.dumps({"citations": [
                {"fragment_id": source["id"], "quote": "Срок ответа 15 дней."},
            ]})}
            result = self.result(**args)
            transport.assert_called_once()
            request = transport.call_args.args[0]
            self.assertEqual(request["thinking"], {"type": "enabled"})
            self.assertEqual(request["reasoning_effort"], "high")
            self.assertNotIn("tools", request)
            self.assertIn("Цитата подтверждена", result["findings"][0]["title"])
            self.assertNotIn("private reasoning", json.dumps(result))
            self.assertEqual(result["web_status"], "not_used")
            transport.return_value["content"] = json.dumps({"citations": [
                {"fragment_id": source["id"], "quote": "Срок ответа 30 дней."},
            ]})
            rejected = self.result(**args)
            self.assertFalse(any(item["status"] == "confirmed" for item in rejected["findings"]))
            self.assertEqual(rejected["errors"][0]["code"], "model_answer_unverified")

    def test_consultation_web_links_use_provider_annotations_and_public_input(self):
        card = self.upload("Внутренний.docx", word("Внутренний срок ответа 15 дней."))
        question = "Какая редакция публичного акта сейчас действует?"
        args = {
            "scenario_id": "consultation", "document_ids": [card["id"]],
            "query": "Какой внутренний срок ответа?", "public_query": question,
            "permissions": {"allow_web": True},
        }
        first = "🗂 Опубликована исходная редакция."
        url = "https://publication.pravo.gov.ru/document/example"
        message = {
            "content": first + " https://made-up.invalid",
            "reasoning_content": "private reasoning",
            "annotations": [{"type": "url_citation", "url_citation": {
                "url": url, "title": "Официальная публикация", "start_index": 2, "end_index": len(first),
            }}],
            "server_tool_calls": [{"calls": [{"type": "deepseek_web_search", "status": "completed"}]}],
        }
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._completion", return_value=message) as transport:
            result = self.result(**args)
            transport.assert_called_once()
            request = transport.call_args.args[0]
            self.assertEqual(request["model"], "deepseek-flash")
            self.assertEqual(request["tools"], [{"type": "deepseek_web_search"}])
            self.assertNotIn("response_format", request)
            self.assertEqual(request["messages"][-1]["content"], question)
            self.assertNotIn("Внутренний", str(request))
            self.assertIn("официальную публикацию", request["messages"][0]["content"])
            self.assertEqual(result["web_status"], "cited")
            self.assertEqual([item["url"] for item in result["web_sources"]], [url])
            self.assertIn(f" [Официальная публикация](<{url}>)", result["markdown"])
            self.assertNotIn("](<https://made-up.invalid", result["markdown"])
            self.assertNotIn("private reasoning", json.dumps(result))
            self.assertIn("Актуальность редакции отдельно не подтверждена", result["markdown"])
            self.assertIn("### По файлам", result["markdown"])
            self.assertIn("### По интернет-источникам", result["markdown"])

            transport.reset_mock()
            args.update(document_ids=[], query="", public_query="Прочитай https://example.com/public")
            transport.return_value = {**message, "server_tool_calls": []}
            unused = self.result(**args)
            self.assertEqual(transport.call_args.args[0]["tools"], [{"type": "deepseek_read_url"}])
            self.assertEqual(unused["web_status"], "not_used")
            self.assertFalse(unused["web_sources"])
            self.assertNotIn(url, unused["markdown"])

            transport.return_value = {
                **message, "server_tool_calls": [{"calls": [{"type": "deepseek_read_url", "status": "completed"}]}],
            }
            read = self.result(**args)
            self.assertEqual(read["web_status"], "cited")
            self.assertEqual(read["web_sources"][0]["url"], url)

            transport.return_value = {**message, "annotations": []}
            uncited = self.result(**{**args, "public_query": question})
            self.assertEqual(uncited["web_status"], "no_sources")
            self.assertNotIn(first, uncited["markdown"])

            transport.reset_mock()
            result = self.result(**{**args, "permissions": {"allow_web": False}})
            transport.assert_not_called()
            self.assertEqual(result["web_status"], "off")

            transport.side_effect = deepseek.ModelUnavailable("synthetic network error")
            result = self.result(**args)
            self.assertEqual(result["web_status"], "unavailable")
            self.assertFalse(result["web_sources"])
            self.assertIn("Веб-источники не проверены", result["markdown"])
        unavailable = self.result(**args)
        self.assertEqual(unavailable["web_status"], "unavailable")
        self.assertFalse(unavailable["web_sources"])

    def test_search_reads_native_pdf_and_rejects_malformed_office(self):
        buffer = BytesIO()
        raw = pdfium.raw
        with closing(pdfium.PdfDocument.new()) as original, closing(original.new_page(200, 200)) as page:
            text = "Response deadline 15 days"
            with closing(pdfium.PdfTextObj(raw.FPDFPageObj_NewTextObj(original, b"Helvetica", 12), pdf=original)) as obj:
                encoded = (raw.FPDF_WCHAR * (len(text) + 1))(*(ord(char) for char in text))
                self.assertTrue(raw.FPDFText_SetText(obj, encoded))
                raw.FPDFPageObj_Transform(obj, 1, 0, 0, 1, 12, 150)
                page.insert_obj(obj)
            page.gen_content()
            original.save(buffer)
        with patch.object(main.recognition, "submit") as OCR:
            card = self.upload("Native.pdf", buffer.getvalue())
            self.assertEqual(OCR.call_args.args[0].entry.id, card["id"])
        result = self.result(document_ids=[card["id"]], query="Response deadline")
        self.assertEqual(len(result["sources"]), 1)
        source = result["sources"][0]
        self.assertEqual((source["origin"], source["quote"], source["location"]["page"]), ("native_text", text, 1))

        unsafe_xml = office_zip({"word/document.xml": '<!DOCTYPE r [<!ENTITY x SYSTEM "file:///test">]><r>&x;</r>'})
        self.json("POST", "/documents", 422, params={"filename": "Malformed.docx"}, content=unsafe_xml)

    def test_short_model_uses_only_approved_sources_and_checks_quotes(self):
        first = self.upload("Инструкция.docx", word("Ответ направляется в течение 15 дней."))
        second = self.upload("Проект.docx", word("Ответ направляется в течение 90 дней."))
        args = dict(document_ids=[first["id"], second["id"]], mention_ids=[first["id"]], query="Как направляется ответ?")
        local = self.result(**args)
        source = local["sources"][0]
        approved = {"allow_model": True, "excerpt_ids": [source["id"]]}
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request") as transport:
            unapproved = self.result(**args, permissions={"allow_model": True})
            self.assertEqual(unapproved["ai"][0]["state"], "declined")
            transport.assert_not_called()
            transport.return_value = deepseek.ModelResponse(mock=False, data={"citations": [{
                "fragment_id": source["id"], "quote": "90 дней",
            }]})
            invalid = self.result(**args, permissions=approved)
            self.assertEqual(invalid["ai"][0]["state"], "failed")
            self.assertFalse(any(row["status"] == "confirmed" for row in invalid["findings"]))
            payload = transport.call_args.args[0]
            self.assertEqual([fragment["fragment_id"] for fragment in payload["fragments"]], [source["id"]])
            self.assertNotIn("90 дней", payload["fragments"][0]["text"])
            transport.return_value = deepseek.ModelResponse(mock=False, data={"citations": [{
                "fragment_id": source["id"], "quote": "15 дней",
            }]})
            valid = self.result(**args, permissions=approved)
            self.assertEqual(valid["findings"][0]["detail"], "15 дней")
            self.assertEqual(valid["findings"][0]["source_ids"], [source["id"]])

            self.pdf("manifest-approved", [["Ответ направляется в течение 120 дней."]])
            self.entries[-1]["approved_fragment_ids"] = ["manifest-approved-1-1"]
            self.manifest.write_text(json.dumps(self.entries, ensure_ascii=False), encoding="utf-8")
            both = {"document_ids": [first["id"], "manifest-approved"], "query": args["query"]}
            local_both = self.result(**both)
            self.assertIn("manifest-approved", {item["document_id"] for item in local_both["sources"]})
            self.result(**both, permissions=approved)
            payload = transport.call_args.args[0]
            self.assertEqual([fragment["fragment_id"] for fragment in payload["fragments"]], [source["id"]])

    def test_lookup_number_uses_requisites_on_first_page(self):
        self.pdf("heading-number", [
            ["Учебное ведомство", "ПОСТАНОВЛЕНИЕ", "от C4 октября 2021 г. N2 655"],
            ["См. постановление № 655"],
        ])
        self.pdf("reference-only", [
            ["Справка", "См. постановление № 655"],
            ["ПРИЛОЖЕНИЕ", "См. постановление № 655"],
        ])
        for entry in self.entries:
            entry["number"] = "655"
        self.manifest.write_text(json.dumps(self.entries, ensure_ascii=False), encoding="utf-8")
        get_library.cache_clear()
        result = self.result(scenario_id="search", document_ids=["heading-number", "reference-only"], query="№655")
        self.assertEqual([row["status"] for row in result["findings"]], ["confirmed", "needs_review"])
        source, = result["sources"]
        self.assertEqual(source["location"]["page"], 1)
        self.assertIn("N2 655", source["quote"])
        self.assertTrue(source["original_url"].endswith("#page=1"))

    def test_task_summary_outputs_table_and_checks_deadlines_against_quote(self):
        card = self.upload("synthetic.docx", word("Отдел А обязан направить уведомление в течение 15 рабочих дней."))
        args = dict(scenario_id="summary", document_ids=[card["id"]], query="Таблица поручений. Выдели сроки")
        local = self.result(**args)
        source = next(source for source in local["sources"] if "15 рабочих дней" in source["quote"])
        task = {"task": "направить уведомление", "owner": "Отдел А", "deadline": "15 рабочих дней",
                "fragment_id": source["id"], "quote": source["quote"]}
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        permission = {"allow_model": True, "excerpt_ids": [source["id"]]}
        with patch.dict(os.environ, env), patch("backend.deepseek._request") as transport:
            transport.return_value = deepseek.ModelResponse(mock=False, data={
                "rows": [task, {**task, "deadline": "5 рабочих дней"}, {**task, "deadline": "рабочих дней"}],
            })
            result = self.result(**args, permissions=permission)
        table, = [row for row in result["findings"] if row["code"] == "ai_task_table"]
        self.assertIn("| направить уведомление | Отдел А | 15 рабочих дней |", table["detail"])
        self.assertIn(source["original_url"], table["detail"])
        self.assertIn(table["detail"], result["markdown"])
        self.assertEqual(transport.call_args.args[0]["fragments"][0]["fragment_id"], source["id"])
        rejected = [row for row in result["findings"] if row["code"] == "task_deadline_unverified"]
        self.assertEqual([row["status"] for row in rejected], ["needs_review", "needs_review"])

    def test_summary_focus_and_model_answer_with_sources(self):
        card = self.upload("Порядок.docx", word(
            "Ответственный исполнитель обязан подготовить ответ в течение 15 календарных дней."
        ))
        args = dict(scenario_id="summary", document_ids=[card["id"]], query="Выдели сроки")
        local = self.result(**args)
        self.assertEqual({row["topic"] for row in local["findings"]}, {"deadlines"})
        source = local["sources"][0]
        permissions = {"allow_model": True, "excerpt_ids": [source["id"]]}
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request") as transport:
            purpose = {"summary": "На подготовку ответа отведено 15 календарных дней.", "citations": [{
                "fragment_id": source["id"], "quote": "15 календарных дней",
            }]}
            transport.return_value = deepseek.ModelResponse(mock=False, data=purpose)
            shown = self.result(**args, permissions=permissions)
            interpretation, = [row for row in shown["findings"] if row["code"] == "ai_summary"]
            self.assertEqual(interpretation["source_ids"], [source["id"]])
            self.assertEqual(interpretation["detail"], purpose["summary"])
            self.assertEqual(transport.call_args.args[0]["question"], args["query"])
            self.assertFalse(transport.call_args.kwargs["thinking"])

            purpose["citations"][0]["quote"] = "45 календарных дней"
            transport.return_value = deepseek.ModelResponse(mock=False, data=purpose)
            fallback = self.result(**args, permissions=permissions)
            self.assertFalse(any(row["code"] == "ai_summary" for row in fallback["findings"]))
            self.assertEqual(fallback["ai"][0]["state"], "failed")

    def test_office_summary_formulas_and_mixed_custom_persistence(self):
        xlsx = self.upload("Реестр.xlsx", workbook())
        docx = self.upload("Регламент.docx", word("Подготовить ответ в течение 10 дней."))
        draft = {
            "title": "Сроки", "formats": ["pdf", "docx", "xlsx"], "operations": [
                {"id": "search"}, {"id": "summary", "topics": ["deadlines"]}, {"id": "spelling"},
            ],
        }
        saved = self.json("POST", "/custom", 201, json=draft)
        scenario_id = saved["id"]
        draft["title"] = "Контроль сроков"
        self.json("PUT", f"/custom/{scenario_id}", json=draft)
        self.assertEqual(self.json("GET", f"/custom/{scenario_id}")["title"], draft["title"])
        args = dict(scenario_id=scenario_id, document_ids=[xlsx["id"], docx["id"]], query="Предельный срок")
        first = self.result(**args)
        second = self.result(**args)
        cached = next(source for source in first["sources"]
                      if source["location"].get("cell") == "B2")
        self.assertEqual(cached["quote"], "15")
        self.assertEqual(cached["location"], {
            "kind": "xlsx", "sheet": "Сроки", "cell": "B2", "table": "СрокиОтвета",
        })
        self.assertEqual(cached["cell_value"], {
            "formula": "=10+5", "cached_value": "15", "value_type": "n", "value": None,
        })
        self.assertEqual(first["sources"], second["sources"])
        self.assertTrue(any(row["topic"] == "deadlines" and cached["id"] in row["source_ids"]
                            for row in first["findings"]))
        spelling = next(row for row in first["coverage"] if row["operation"] == "spelling")
        self.assertEqual({row["state"] for row in spelling["documents"]}, {"skipped"})
        response = self.client.delete(f"{API}/custom/{scenario_id}")
        self.assertEqual(response.status_code, 204)
        self.json("POST", "/runs", 404, json=args)

    def test_custom_transfer_validates_without_saving_and_round_trips_operations(self):
        doc = self.upload("Регламент.docx", word("Подготовить ответ в течение 10 дней."))
        draft = {
            "title": "Сводка сроков", "description": "Сроки из текста", "instruction": "Учитывай сроки.",
            "formats": ["docx"], "operations": [{"id": "summary", "topics": ["deadlines"]}],
            "icon": "summary", "color": "teal",
        }
        source = self.json("POST", "/custom", 201, json=draft)
        transfer = self.json("GET", f"/custom/{source['id']}/export")
        self.assertEqual(set(transfer), {"version", "type", "scenario"})
        self.assertEqual(transfer["version"], 1)
        self.assertEqual(transfer["type"], "custom")
        self.assertEqual({**transfer["scenario"], "operations": [
            {"id": op["id"], "topics": op["topics"]} for op in transfer["scenario"]["operations"]
        ]}, draft)
        preview = self.json("POST", "/custom/import/preview", json=transfer)
        self.assertTrue(preview["name_conflict"])
        self.json("POST", "/custom/import", 409, json=transfer)
        invalid = (
            {**transfer, "version": True}, {**transfer, "version": 2},
            {**transfer, "permissions": {"allow_model": True}},
            {**transfer, "scenario": {**transfer["scenario"], "icon": "<svg/>"}},
            {**transfer, "scenario": {**transfer["scenario"], "operations": [{"id": "web_search"}]}},
            {**transfer, "scenario": {**transfer["scenario"], "operations": [{"id": "full_ai"}], "formats": ["pdf"]}},
        )
        for item in invalid:
            with self.subTest(item=item):
                self.json("POST", "/custom/import/preview", 422, json=item)
                self.json("POST", "/custom/import", 422, json=item)
        self.assertEqual(self.json("GET", "/custom"), [source])
        transfer["scenario"]["title"] += " (копия)"
        copy = self.json("POST", "/custom/import", 201, json=transfer)
        self.assertNotEqual(source["id"], copy["id"])
        first = self.result(scenario_id=source["id"], document_ids=[doc["id"]])
        second = self.result(scenario_id=copy["id"], document_ids=[doc["id"]])
        for field in ("operations", "findings", "sources", "coverage", "ai"):
            self.assertEqual(first[field], second[field])
        self.assertTrue(second["sources"])
        self.assertEqual(second["ai"][0]["state"], "not_requested")

    def impact_inputs(self, instruction, *, pages=1, old=None, new=None):
        duty = "Отдел готовит ответ на первичное обращение в течение {} календарных дней со дня регистрации обращения."
        self.pdf("v-second", [[REVISION_HEADER, old or f"3. {duty.format(30)}"]])
        self.pdf("v-first", [[REVISION_HEADER, new or f"9. {duty.format(15)}"]])
        self.pdf("guide", [instruction], total_pages=pages)
        return {
            "scenario_id": "change_impact",
            "document_ids": ["guide", "v-first", "v-second"],
            "change_impact": {"old_revision_id": "v-second", "new_revision_id": "v-first", "instruction_id": "guide"},
        }

    def test_change_impact_old_deadline_has_three_versioned_sources(self):
        rule = "7. Отдел готовит ответ на первичное обращение в течение 30 календарных дней со дня регистрации обращения."
        payload = self.impact_inputs([rule])
        other = self.upload("Проект.docx", word("Постороннее прикрепление."))
        payload["document_ids"].append(other["id"])
        originals = {doc: (self.root / f"{doc}.pdf").read_bytes() for doc in payload["change_impact"].values()}
        result = self.result(**payload)
        finding, = result["findings"]
        self.assertEqual(finding["code"], "change_impact_outdated_deadline")
        self.assertEqual(result["operations"][0]["state"], "completed")
        self.assertIn("Сверьте п. 7 инструкции", finding["title"])
        self.assertIn("с 30 до 15 календарных дней", finding["title"])
        self.assertEqual(result["ai"][0]["requests_attempted"], 0)
        self.assertEqual(result["document_ids"], ["v-second", "v-first", "guide"])
        self.assertEqual(finding["source_ids"], [item["id"] for item in result["sources"]])
        self.assertEqual([source["document_id"] for source in result["sources"]], result["document_ids"])
        for source in result["sources"]:
            self.assertIn(source["original_url"], result["markdown"])
            self.assertTrue(source["original_url"].endswith("#page=1"))
            line = 1 if source["document_id"] == "guide" else 2
            self.assertIn(f"{source['document_id']}-1-{line}", source["location"]["fragment_ids"])
            url = source["original_url"].split("#")[0]
            self.assertEqual(self.client.get(url).content, originals[source["document_id"]])
        self.assertEqual(result["sources"][2]["quote"], rule)
        self.assertEqual(result["markdown"].count("Сверьте"), 1)

    def test_change_impact_agreement_ignores_deadline_for_another_procedure(self):
        result = self.result(**self.impact_inputs([
            "7. Отдел готовит ответ на повторное обращение в течение 30 календарных дней со дня регистрации обращения.",
            "8. Отдел готовит ответ на первичное обращение в течение",
            "15 календарных дней с даты регистрации первичного обращения.",
        ]))
        finding, = result["findings"]
        self.assertEqual(finding["code"], "change_impact_aligned")
        self.assertEqual(finding["title"], "Срок согласован")
        self.assertIn("п. 8", finding["detail"])
        self.assertEqual(result["sources"][2]["location"]["fragment_ids"], ["guide-1-2", "guide-1-3"])
        self.assertNotIn("повторное", result["markdown"])

    def test_change_impact_requires_same_document_identity(self):
        duty = "7. Отдел готовит ответ на первичное обращение в течение {} календарных дней со дня регистрации."
        before = self.upload("До.docx", word_paragraphs(REVISION_HEADER, duty.format(30)))
        guide = self.upload("Инструкция.docx", word_paragraphs(duty.format(30)))
        for heading, expected in (
            (REVISION_HEADER.replace("№ 11", "№ 89"), "Реквизиты старой и новой редакций различаются"),
            (REVISION_HEADER.replace("делопроизводства", "обращений"), "Реквизиты старой и новой редакций различаются"),
            (REVISION_HEADER.replace("5 марта", "6 марта"), "Реквизиты старой и новой редакций различаются"),
            ("Проект приказа", "Не прочитаны однозначные реквизиты"),
        ):
            with self.subTest(heading=heading):
                after = self.upload("После.docx", word_paragraphs(heading, duty.format(15)))
                result = self.result(
                    scenario_id="change_impact", document_ids=[before["id"], after["id"], guide["id"]],
                    change_impact={"old_revision_id": before["id"], "new_revision_id": after["id"], "instruction_id": guide["id"]},
                )
                finding, = result["findings"]
                self.assertEqual((finding["code"], finding["status"]), ("change_impact_needs_review", "needs_review"))
                self.assertIn(expected, finding["detail"])
                self.assertEqual([source["document_id"] for source in result["sources"]], [before["id"], after["id"]])
                self.assertEqual(result["sources"][0]["quote"], REVISION_HEADER)
                self.assertFalse(result["coverage"][0]["deadline_comparisons"])

    def test_change_impact_incomplete_instruction_ocr_requires_review(self):
        result = self.result(**self.impact_inputs([
            "7. Отдел готовит ответ на первичное обращение в течение 15 календарных дней со дня регистрации обращения.",
        ], pages=2))
        finding, = result["findings"]
        self.assertEqual(finding["status"], "needs_review")
        self.assertIn("Инструкция", finding["detail"])
        self.assertIn("не все страницы", finding["detail"])
        self.assertIn("страницах 2", finding["detail"])
        self.assertNotIn("Срок согласован", result["markdown"])

    def test_change_impact_ambiguity_or_different_terms_require_review(self):
        requirement = "Отдел готовит ответ на первичное обращение в течение 15 календарных дней со дня регистрации обращения"
        variants = [
            ([f"7. {requirement}.", f"8. {requirement}."], "несколько подходящих пунктов"),
            ([f"7. {requirement}. Правило применяется только в электронном виде."], "условия применения"),
            (["При подаче через портал действуют следующие правила:", f"7. {requirement}."], "условия применения"),
            ([f"7. {requirement.replace('регистрации', 'поступления')}."], "отсчёт от регистрации"),
            ([f"7. {requirement.replace('Отдел', 'Специалист')}."], "другой исполнитель"),
            ([f"7. {requirement.replace('календарных', 'рабочих')}."], "разный вид дней"),
            ([f"7. {requirement.replace('15', '20')}."], "третий срок"),
        ]
        for clauses, reason in variants:
            with self.subTest(reason=reason):
                self.entries.clear()
                result = self.result(**self.impact_inputs(clauses))
                finding, = result["findings"]
                self.assertEqual(finding["status"], "needs_review")
                self.assertIn(reason, finding["detail"])
                self.assertNotIn("Срок согласован", result["markdown"])

    def test_change_impact_does_not_infer_change_from_renumbering(self):
        rule = "Отдел готовит ответ на первичное обращение в течение 30 календарных дней со дня регистрации обращения."
        result = self.result(**self.impact_inputs([f"1. {rule}"], new=f"10. {rule}"))
        finding, = result["findings"]
        self.assertEqual(finding["code"], "change_impact_unchanged")
        self.assertEqual([source["document_id"] for source in result["sources"]], ["v-second", "v-first", "guide"])

    def test_change_impact_checks_instruction_when_revisions_have_the_same_deadline(self):
        rule = "Отдел готовит ответ на первичное обращение в течение {} календарных дней со дня регистрации обращения."
        for clauses, reason, sources in (
            ([f"2. {rule.format(10)}"], "Проверьте роли файлов", ["v-second", "v-first", "guide"]),
            (["1. Текст инструкции."], "Не найден пункт", ["v-second", "v-first"]),
        ):
            with self.subTest(reason=reason):
                self.entries.clear()
                result = self.result(**self.impact_inputs(clauses, old=f"1. {rule.format(15)}", new=f"7. {rule.format(15)}"))
                finding, = result["findings"]
                self.assertEqual(finding["code"], "change_impact_needs_review")
                self.assertIn(reason, finding["detail"])
                self.assertEqual([source["document_id"] for source in result["sources"]], sources)

    def test_change_impact_accepts_word_instruction_and_cites_original(self):
        impact = next(scenario for scenario in self.json("GET", "/catalog")["builtins"] if scenario["id"] == "change_impact")
        self.assertEqual(impact["draft"]["formats"], ["pdf", "docx"])
        duty = "Отдел готовит ответ на первичное обращение в течение 30 календарных дней со дня регистрации обращения."
        original = word(duty)
        guide = self.upload("Инструкция.docx", original)
        payload = self.impact_inputs(["1. Текст инструкции."])
        payload["document_ids"].append(guide["id"])
        payload["change_impact"]["instruction_id"] = guide["id"]
        result = self.result(**payload)
        finding, = result["findings"]
        self.assertEqual(finding["code"], "change_impact_outdated_deadline")
        self.assertEqual(result["operations"][0]["state"], "completed")
        self.assertEqual(result["ai"][0]["requests_attempted"], 0)
        source = result["sources"][2]
        self.assertEqual(source["quote"], duty)
        self.assertEqual(source["version"], guide["version"])
        self.assertEqual(source["location"]["kind"], "docx")
        self.assertEqual(source["location"]["element"], "table_cell")
        self.assertEqual(source["location"]["block_path"], [2, 1, 1, 1])
        self.assertEqual(result["coverage"][0]["documents"][2]["format"], "docx")
        self.assertEqual(self.client.get(source["original_url"]).content, original)

    def test_change_impact_accepts_word_revisions_and_rejects_ambiguous_or_incomplete_word(self):
        duty = "Отдел готовит ответ на первичное обращение в течение {} календарных дней со дня регистрации обращения."
        before = self.upload("До.docx", word_paragraphs(REVISION_HEADER, duty.format(30)))
        after = self.upload("После.docx", word_paragraphs("Управления делопроизводства", "ПРИКАЗ", "от 5 марта 2025 г. № 11",
                                                         "2. " + duty.format(15)))
        valid = word_paragraphs("Заголовок", "7. " + duty.format(15))
        ambiguous = word_paragraphs(duty.format(15), duty.format(30))
        incomplete = word_paragraphs(duty.format(15), extra='<w:p><w:r><w:drawing/></w:r></w:p>')
        conditional = word_paragraphs("При подаче через портал действуют следующие правила:", duty.format(15))
        for original, code, reason in [
            (valid, "change_impact_aligned", "п. 7"),
            (ambiguous, "change_impact_needs_review", "несколько подходящих пунктов"),
            (incomplete, "change_impact_needs_review", "вложенные объекты"),
            (conditional, "change_impact_needs_review", "условия применения"),
        ]:
            with self.subTest(reason=reason):
                guide = self.upload("Инструкция.docx", original)
                result = self.result(
                    scenario_id="change_impact", document_ids=[before["id"], after["id"], guide["id"]],
                    change_impact={"old_revision_id": before["id"], "new_revision_id": after["id"], "instruction_id": guide["id"]},
                )
                finding, = result["findings"]
                self.assertEqual(finding["code"], code)
                self.assertIn(reason, finding["detail"])
                self.assertTrue(all(source["location"]["kind"] == "docx" for source in result["sources"]))
                if code == "change_impact_aligned":
                    self.assertEqual(result["sources"][2]["location"]["block_path"], [2])

    def test_change_impact_requires_explicit_distinct_attachment_roles(self):
        payload = self.impact_inputs(["1. Текст инструкции."])
        roles = payload.pop("change_impact")
        self.json("POST", "/runs", 422, json=payload)
        for invalid in ({**roles, "instruction_id": roles["new_revision_id"]}, {**roles, "instruction_id": "other"}):
            self.json("POST", "/runs", 422, json={**payload, "change_impact": invalid})
        other = self.upload("Инструкция.xlsx", workbook())
        payload["document_ids"].append(other["id"])
        self.json("POST", "/runs", 422, json={**payload, "change_impact": {**roles, "instruction_id": other["id"]}})

    def test_spelling_checks_saved_ocr_and_cites_the_fragment(self):
        self.pdf("scan", [["Пустая страница для проверки."], ["Отдел направляет отчёт на соглосование."]], total_pages=3)
        result = self.result(scenario_id="spelling", document_ids=["scan"])
        operation, = result["operations"]
        self.assertEqual(operation["state"], "partial")
        self.assertIn("Проверено 2 из 3 стр.", operation["summary"])
        coverage, = result["coverage"][0]["documents"]
        self.assertEqual(coverage["fully_processed_pages"], 0)
        self.assertEqual(coverage["partially_processed_pages"], 2)
        self.assertEqual([page["page"] for page in coverage["skipped_pages"]], [3])
        finding, = result["findings"]
        self.assertEqual((finding["status"], finding["original_word"], finding["suggestion"]),
                         ("needs_review", "соглосование", "согласование"))
        source, = result["sources"]
        self.assertEqual(finding["source_ids"], [source["id"]])
        self.assertEqual(source["origin"], "ocr")
        self.assertEqual(source["location"]["fragment_ids"], ["scan-2-1"])
        self.assertTrue(source["original_url"].endswith("#page=2"))

        self.pdf("empty", [[]])
        empty = self.result(scenario_id="spelling", document_ids=["empty"])
        self.assertEqual(empty["operations"][0]["state"], "unavailable")
        self.assertIn("Проверено 0 из 1 стр.", empty["operations"][0]["summary"])

    def test_package_relationships_and_spelling_coverage(self):
        example = test_package_report.PackageReportAmendmentsTest()
        self.pdf("act703", [example.amendment()])
        self.pdf("act432", [example.previous])
        self.pdf("damaged", [example.amendment("№ 75?0")])
        before = self.result(scenario_id="package", document_ids=["act703"])
        self.assertTrue(any(row["status"] == "not_found" and "432" in row["title"] for row in before["findings"]))
        result = self.result(scenario_id="package", document_ids=["act703", "act432"])
        confirmed = next(row for row in result["findings"] if row["status"] == "confirmed" and "432" in row["title"])
        by_source = {source["id"]: source for source in result["sources"]}
        self.assertEqual({by_source[key]["document_id"] for key in confirmed["source_ids"]}, {"act703", "act432"})
        self.assertTrue(any(action["type"] == "attach_missing" and "855" in action["label"]
                            for action in result["actions"]))
        damaged = self.result(scenario_id="package", document_ids=["damaged", "act432"])
        self.assertTrue(any(row["title"] == AMENDED_ACT_LABEL and row["status"] == "needs_review"
                            for row in damaged["findings"]))
        self.assertFalse(any(action["type"] == "attach_missing" for action in damaged["actions"]))
        spelling = self.result(scenario_id="spelling", document_ids=["act703"])
        self.assertEqual(spelling["operations"][0]["state"], "partial")
        self.assertIn("Проверено 1 из 1 стр.", spelling["operations"][0]["summary"])
        self.assertEqual(self.client.get("/api/v1/library/act703/pdf").status_code, 200)
        legacy = self.client.post("/api/v1/package-report", json={"document_ids": ["act703", "act432"]})
        self.assertEqual(legacy.status_code, 200)
        original = (self.root / "act703.pdf").read_bytes()
        added = self.upload("Синтетический PDF.pdf", original)
        self.assertEqual(added["format"], "pdf")
        self.assertEqual(self.client.get(added["original_url"]).content, original)
        self.assertEqual(self.client.get(f"/api/v1/library/{added['id']}/pdf").content, original)

    def test_package_model_uses_only_approved_candidate_pair_and_keeps_review(self):
        self.pdf("appendix", [
            ["ПОСТАНОВЛЕНИЕ", "от C4 октября 2021 г. N2 655"],
            ["Утвердить порядок согласно приложению № 2."],
            ["ПРИЛОЖЕНИЕ № 2", "к постановлению Правительства", "от 04 октября 2021 г. № 655"],
        ])
        args = {"scenario_id": "package", "document_ids": ["appendix"]}
        local = self.result(**args)
        candidate = next(row for row in local["findings"] if row["status"] == "needs_review"
                         and len(row["source_ids"]) == 2)
        ids = candidate["source_ids"]
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_API_KEY": "synthetic-test",
               "DEEPSEEK_DATA_TRANSFER_APPROVED": "true"}

        def response(fragments, **kwargs):
            self.assertEqual(len(fragments), 2)
            self.assertEqual({fragment.page for fragment in fragments}, {2, 3})
            return deepseek.ModelResponse(mock=False, data={"suggestions": [{
                "left_id": fragments[0].fragment_id, "right_id": fragments[1].fragment_id,
                "kind": "related", "reason": "Номера совпадают; проверьте раздел.",
            }]})

        with patch.dict(os.environ, env), patch("backend.checks.package_semantic.deepseek.request_json", side_effect=response) as model:
            rejected = self.result(**args, permissions={"allow_model": True, "excerpt_ids": [ids[0], "0" * 64]})
            self.assertEqual(rejected["ai"][0]["state"], "declined")
            model.assert_not_called()
            result = self.result(**args, permissions={"allow_model": True, "excerpt_ids": ids})
            model.assert_called_once()
        self.assertEqual(result["ai"][0]["state"], "completed")
        row = next(row for row in result["findings"] if "Комментарий DeepSeek" in row["detail"])
        self.assertEqual(row["status"], "needs_review")
        self.assertEqual(set(row["source_ids"]), set(ids))

    def full_permissions(self, card):
        return {"allow_model": True, "full_text": {
            "document_id": card["id"], "version": card["version"], "approved": True,
        }}

    def test_full_review_coverage_block_error_and_version_consent(self):
        path = self.pdf("long", [[f"Срок выполнения {n} дней." for n in range(1, 63)],
                                 [f"Срок выполнения {n} дней." for n in range(63, 76)]], total_pages=3)
        card = self.json("GET", "/documents/long")
        seen = []
        fail_block = True

        def provider(data, instructions, max_tokens, *, thinking):
            self.assertTrue(thinking)
            fragments = data["fragments"]
            if fragments[0]["fragment_id"].startswith("fact-"):
                cites = [
                    {"fragment_id": item["fragment_id"], "quote": json.loads(item["text"])["quote"]}
                    for item in fragments
                ]
                return deepseek.ModelResponse(mock=False, data={"findings": [{
                    "category": "dates_deadlines", "description": "Сроки могут различаться.", "citations": cites[:2],
                }]})
            seen.extend(item["text"] for item in fragments)
            if fail_block and any(item["text"] == "Срок выполнения 44 дней." for item in fragments):
                raise deepseek.ModelUnavailable("synthetic block failure")
            first = fragments[0]
            return deepseek.ModelResponse(mock=False, data={"findings": [], "facts": [{
                "kind": "deadline", "key": "срок выполнения",
                "citation": {"fragment_id": first["fragment_id"], "quote": first["text"]},
            }]})

        args = dict(scenario_id="full_ai", document_ids=["long"], query="Только одно предложение",
                    parameters=[{"id": "full_ai", "categories": ["dates_deadlines"]}])
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request", side_effect=provider) as transport:
            invalid = self.full_permissions(card)
            invalid["full_text"]["approved"] = "true"
            self.json("POST", "/runs", 422, json={**args, "permissions": invalid})
            no_consent = self.result(**args, permissions={"allow_model": True})
            self.assertEqual(no_consent["ai"][0]["state"], "declined")
            transport.assert_not_called()
            result = self.result(**args, permissions=self.full_permissions(card))
            self.assertEqual(len(set(seen)), 75)
            self.assertEqual(result["ai"][0]["state"], "partial")
            coverage = result["coverage"][0]
            self.assertEqual((coverage["blocks_total"], coverage["blocks_processed"]), (3, 2))
            self.assertEqual(coverage["cross_check"], "partial")
            self.assertEqual(coverage["cross_groups_processed"], 1)
            doc = coverage["documents"][0]
            self.assertEqual((doc["total_pages"], doc["text_pages"]), (3, 2))
            self.assertEqual((doc["fully_processed_pages"], doc["partially_processed_pages"]), (1, 1))
            self.assertIn(3, {page["page"] for page in doc["skipped_pages"]})
            self.assertEqual(coverage["skipped_blocks"][0]["index"], 2)
            self.assertEqual(len([row for row in result["findings"] if row["status"] == "potential"]), 1)
            fail_block = False
            full = self.result(**args, permissions=self.full_permissions(card))["coverage"][0]
            self.assertEqual((full["blocks_processed"], full["cross_check"]), (3, "completed"))
            self.assertEqual(full["documents"][0]["fully_processed_pages"], 2)

            transport.reset_mock()
            blank_pdf(path, 4)
            self.assertEqual(self.client.get(card["original_url"]).status_code, 409)
            stale = self.result(**args, permissions=self.full_permissions(card))
            self.assertEqual(stale["ai"][0]["state"], "declined")
            transport.assert_not_called()

    def test_unverified_observation_does_not_discard_cross_block_facts(self):
        lines = [f"Строка справки {index}." for index in range(40)]
        self.pdf("synthetic-conflict", [
            ["Срок ответа — 15 рабочих дней.", *lines[:20]],
            [*lines[20:], "Срок ответа — 45 рабочих дней."],
        ])
        card = self.json("GET", "/documents/synthetic-conflict")

        def provider(data, instructions, max_tokens, *, thinking):
            self.assertTrue(thinking)
            fragments = data["fragments"]
            if fragments[0]["fragment_id"].startswith("fact-"):
                quotes = [{"fragment_id": row["fragment_id"], "quote": json.loads(row["text"])["quote"]}
                          for row in fragments]
                return deepseek.ModelResponse(mock=False, data={"findings": [{
                    "category": "dates_deadlines", "description": "Сроки различаются.", "citations": quotes,
                }]})
            evidence = next(row for row in fragments if "рабочих дней." in row["text"])
            quote = {"fragment_id": evidence["fragment_id"], "quote": evidence["text"]}
            return deepseek.ModelResponse(mock=False, data={
                "findings": [{"category": "dates_deadlines", "description": "Одиночный срок.", "citations": [quote]}],
                "facts": [{"kind": "deadline", "key": "Срок ответа", "citation": quote}],
            })

        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request", side_effect=provider):
            result = self.result(scenario_id="full_ai", document_ids=[card["id"]],
                                 permissions=self.full_permissions(card))
        coverage, = result["coverage"]
        self.assertEqual((coverage["blocks_processed"], coverage["cross_check"]), (2, "completed"))
        self.assertEqual(result["ai"][0]["state"], "partial")
        self.assertTrue(any(row["code"] == "block_rows_unverified" for row in result["findings"]))
        finding, = [row for row in result["findings"] if row["status"] == "potential"]
        self.assertEqual(len(finding["source_ids"]), 2)

    def test_full_review_keeps_verifiable_rows_in_mixed_cross_response(self):
        lines = [f"Строка справки {index}." for index in range(40)]
        self.pdf("synthetic-conflict", [
            ["Срок ответа — 15 рабочих дней.", *lines[:20]],
            [*lines[20:], "Срок ответа — 45 рабочих дней."],
        ])
        card = self.json("GET", "/documents/synthetic-conflict")
        include_valid = True

        def provider(data, instructions, max_tokens, *, thinking):
            fragments = data["fragments"]
            if fragments[0]["fragment_id"].startswith("fact-"):
                citations = [{"fragment_id": row["fragment_id"], "quote": json.loads(row["text"])["quote"]}
                             for row in fragments]
                valid = {"category": "dates_deadlines", "description": "Сроки различаются.", "citations": citations}
                invalid_quote = {**citations[1], "quote": "Срок ответа — 99 рабочих дней."}
                findings = [
                    {"category": "dates_deadlines"},
                    {**valid, "citations": [citations[0], invalid_quote]},
                ]
                if include_valid:
                    findings.insert(1, valid)
                return deepseek.ModelResponse(mock=False, data={"findings": findings})
            evidence = next(row for row in fragments if "рабочих дней." in row["text"])
            return deepseek.ModelResponse(mock=False, data={"findings": [], "facts": [{
                "kind": "deadline", "key": "Срок ответа",
                "citation": {"fragment_id": evidence["fragment_id"], "quote": evidence["text"]},
            }]})

        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        request = dict(scenario_id="full_ai", document_ids=[card["id"]], permissions=self.full_permissions(card))
        with patch.dict(os.environ, env), patch("backend.deepseek._request", side_effect=provider):
            mixed = self.result(**request)
            include_valid = False
            invalid = self.result(**request)

        self.assertEqual(mixed["coverage"][0]["cross_check"], "partial")
        self.assertEqual(mixed["ai"][0]["state"], "partial")
        self.assertEqual(mixed["operations"][0]["state"], "partial")
        self.assertTrue(any(row["code"] == "cross_rows_unverified" and row["status"] == "needs_review"
                            for row in mixed["findings"]))
        finding, = [row for row in mixed["findings"] if row["status"] == "potential"]
        quotes = [source["quote"] for source in mixed["sources"] if source["id"] in finding["source_ids"]]
        self.assertCountEqual(quotes, ["Срок ответа — 15 рабочих дней.", "Срок ответа — 45 рабочих дней."])
        self.assertEqual(invalid["coverage"][0]["cross_check"], "failed")
        self.assertFalse(any(row["status"] == "potential" for row in invalid["findings"]))

    def test_cancellation_keeps_completed_block(self):
        self.pdf("long", [[f"Положение {n}." for n in range(90)]])
        card = self.json("GET", "/documents/long")
        second_started = Event()
        release = Event()
        attempts = 0

        def provider(data, instructions, max_tokens, *, thinking):
            self.assertTrue(thinking)
            nonlocal attempts
            attempts += 1
            if attempts == 2:
                second_started.set()
                if not release.wait(5):
                    raise deepseek.ModelUnavailable("test timed out")
            return deepseek.ModelResponse(mock=False, data={"findings": [], "facts": []})

        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request", side_effect=provider):
            run_id = self.start(scenario_id="full_ai", document_ids=["long"], permissions=self.full_permissions(card))
            try:
                self.assertTrue(second_started.wait(5))
                running = self.json("GET", f"/runs/{run_id}")
                self.assertEqual(running["result"]["coverage"][0]["blocks_processed"], 1)
                self.assertEqual(self.json("POST", f"/runs/{run_id}/cancel")["state"], "cancelling")
            finally:
                release.set()
            final = self.wait(run_id)
            self.assertEqual(final["state"], "cancelled")
            self.assertEqual(final["result"]["coverage"][0]["blocks_processed"], 2)
            self.assertEqual(attempts, 2)

    def test_wizard_only_proposes_valid_config_and_rejects_document_input(self):
        draft = {"title": "Сроки", "formats": ["pdf"], "operations": [{"id": "summary", "topics": ["deadlines"]}]}
        request = {"description": "Выделить сроки", "allow_model": True}
        self.assertEqual(self.json("POST", "/wizard", json=request)["state"], "unavailable")
        self.json("POST", "/wizard", 422, json={**request, "document_ids": ["one"]})
        env = {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true", "DEEPSEEK_API_KEY": "synthetic"}
        with patch.dict(os.environ, env), patch("backend.deepseek._request") as transport:
            transport.return_value = deepseek.ModelResponse(mock=False, data=draft)
            result = self.json("POST", "/wizard", json=request)
            self.assertEqual(result["state"], "draft")
            outbound = transport.call_args.args[0]
            self.assertEqual(set(outbound), {"description", "operations"})
            bad = {**draft, "operations": [{"id": "arbitrary_shell"}]}
            transport.return_value = deepseek.ModelResponse(mock=False, data=bad)
            self.assertEqual(self.json("POST", "/wizard", json=request)["state"], "invalid_response")
        self.assertEqual(self.json("GET", "/custom"), [])
        self.assertFalse((self.root / "scenarios.json").exists())
