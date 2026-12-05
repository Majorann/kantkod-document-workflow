import json
import os
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from docx import Document
from fastapi.testclient import TestClient

from backend.core.templates import DEFAULT_ROOT
from backend.main import app


API = "/api/v1/scenarios"
DRAFTS = API + "/document-drafts"
TEMPLATE = {"template_id": "government-resolution", "template_version": "v1"}


class DocumentDraftTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {
            "KANTKOD_LIBRARY": str(Path(directory) / "library.json"),
            "KANTKOD_TEMPLATES": str(DEFAULT_ROOT),
            "DEEPSEEK_MODE": "live",
            "DEEPSEEK_API_KEY": "test-key",
            "DEEPSEEK_DATA_TRANSFER_APPROVED": "true",
        }))
        self.client = TestClient(app)
        self.addCleanup(self.client.close)

    def upload(self, name, text):
        response = self.client.post(API + "/documents", params={"filename": name}, content=text.encode())
        self.assertEqual(response.status_code, 201, response.text)
        return {key: response.json()[key] for key in ("id", "version")}

    def test_reuses_template_and_sources_with_explicit_approval(self):
        reference = self.upload("reference.txt", "Типовой регламент. Старый подписант Петров.")
        inputs = self.upload("input.txt", "Провести инвентаризацию. Подписант Иванов.")
        settings = {**TEMPLATE, "instruction": "Краткий проект", "references": [reference]}
        profile = self.client.put(DRAFTS + "/profiles/test-profile", json={**settings, "title": "Инвентаризация"})
        self.assertEqual(profile.status_code, 200, profile.text)
        self.assertEqual(self.client.get(DRAFTS + "/profiles").json(), [profile.json()])
        self.assertNotIn("inputs", profile.json())
        request = {**settings, "inputs": [inputs]}
        with patch("backend.deepseek._completion") as transport:
            response = self.client.post(DRAFTS + "/preview", json=request)
            self.assertEqual(response.status_code, 200, response.text)
            preview = response.json()
            source, exemplar = preview["passages"]
            self.assertEqual((source["role"], exemplar["role"]), ("input", "reference"))
            approved = {**request, "fingerprint": preview["fingerprint"], "approved": True}
            response = self.client.post(DRAFTS + "/generate", json={**approved, "approved": False})
            self.assertEqual(response.status_code, 403, response.text)
            response = self.client.post(DRAFTS + "/generate", json={**approved, "instruction": "Другая инструкция"})
            self.assertEqual(response.status_code, 409, response.text)
            transport.assert_not_called()
            fields = [
                {"field": "title", "value": "Об инвентаризации", "fragment_id": source["id"], "quote": "Провести инвентаризацию."},
                {"field": "signer.name", "value": "Петров", "fragment_id": exemplar["id"], "quote": "Старый подписант Петров."},
                {"field": "number", "value": "15", "fragment_id": source["id"], "quote": "Выдуманная цитата"},
            ]
            transport.return_value = {"content": json.dumps({"fields": fields})}
            response = self.client.post(DRAFTS + "/generate", json=approved)
            self.assertEqual(response.status_code, 200, response.text)
            self.assertEqual(response.json(), {"fields": fields[:1]})
            sent = json.loads(transport.call_args.args[0]["messages"][1]["content"])
            self.assertEqual([item["text"] for item in sent["fragments"]], [source["text"], exemplar["text"]])

        payload = {
            "title": response.json()["fields"][0]["value"], "basis": "Учебное задание",
            "points": ["Провести инвентаризацию."], "signer": {"name": "Иванов", "position": "Руководитель"},
        }
        rendered = self.client.post("/api/v1/templates/government-resolution/versions/v1/render", json=payload)
        self.assertEqual(rendered.status_code, 200, rendered.text if rendered.status_code != 200 else "")
        self.assertIn("Об инвентаризации", [paragraph.text for paragraph in Document(BytesIO(rendered.content)).paragraphs])

    def test_preview_rejects_stale_file_and_generate_rejects_empty_model_answer(self):
        source = self.upload("input.txt", "Учебный пример.")
        stale = {**source, "version": "0" * 64}
        response = self.client.post(DRAFTS + "/preview", json={**TEMPLATE, "inputs": [stale]})
        self.assertEqual(response.status_code, 409, response.text)

        request = {**TEMPLATE, "brief": "Подготовить план инвентаризации."}
        response = self.client.post(DRAFTS + "/preview", json=request)
        self.assertEqual(response.status_code, 200, response.text)
        with patch("backend.deepseek._completion", return_value={"content": '{"fields": []}'}):
            response = self.client.post(DRAFTS + "/generate", json={
                **request, "fingerprint": response.json()["fingerprint"], "approved": True,
            })
        self.assertEqual(response.status_code, 502, response.text)

    def test_preview_prioritizes_search_hit_beyond_first_fragments(self):
        source = self.upload("input.txt", "\n".join(
            [f"Обычная строка {line}." for line in range(30)] + ["Срок инвентаризации 15 декабря."],
        ))
        request = {**TEMPLATE, "inputs": [{**source, "quote": "Срок инвентаризации 15 декабря."}]}
        response = self.client.post(DRAFTS + "/preview", json=request)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["passages"][0]["text"], "Срок инвентаризации 15 декабря.")
        self.assertEqual(len(response.json()["passages"]), 24)

        request["inputs"][0]["quote"] = "Неподтверждённое утверждение из строки поиска."
        response = self.client.post(DRAFTS + "/preview", json=request)
        self.assertEqual(response.status_code, 200, response.text)
        preview = response.json()
        self.assertTrue(any("Не удалось восстановить точную цитату" in limit for limit in preview["limits"]))
        self.assertNotIn(request["inputs"][0]["quote"], [item["text"] for item in preview["passages"]])
