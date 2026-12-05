import json
import os
import shutil
import unittest
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from docx import Document
from httpx import ASGITransport, AsyncClient

from backend.main import app

from .templates import DEFAULT_ROOT, DOCX_MEDIA_TYPE, RegionalAct


CATALOG_URL = "/api/v1/templates"
RESOLUTION = "government-resolution"
DECREE = "governor-decree"
PAYLOAD = {
    "title": "О мерах А & Б <проект>",
    "basis": "В целях проверки демонстрационного бланка.",
    "points": ["Утвердить план.", "Назначить ответственного."],
    "signer": {"position": "Губернатор области", "name": "И.И. Иванов"},
}


class TemplatesApiTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        settings = patch.dict(os.environ, {"KANTKOD_TEMPLATES": str(DEFAULT_ROOT)})
        settings.start()
        self.addCleanup(settings.stop)

    @staticmethod
    async def exchange(path, payload=None):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            response = await (client.get(path) if payload is None else client.post(path, json=payload))
        return response.status_code, dict(response.headers.raw), response.content

    async def test_catalog_lists_both_templates_and_schemas_match_form_model(self):
        status, _, body = await self.exchange(CATALOG_URL)
        self.assertEqual(status, 200)
        self.assertEqual({item["id"]: item for item in json.loads(body)}, {
            RESOLUTION: {"id": RESOLUTION, "title": "Постановление", "version": "v1", "demo": True},
            DECREE: {"id": DECREE, "title": "Указ", "version": "v1", "demo": True},
        })
        for template in (RESOLUTION, DECREE):
            with self.subTest(template=template):
                status, _, body = await self.exchange(f"{CATALOG_URL}/{template}/versions/v1")
                self.assertEqual(status, 200)
                self.assertEqual(json.loads(body), RegionalAct.model_json_schema())

    async def test_download_both_editable_documents_with_correct_headings_and_escaped_text(self):
        headings = {
            RESOLUTION: ["ПРАВИТЕЛЬСТВО КАЛИНИНГРАДСКОЙ ОБЛАСТИ", "ПОСТАНОВЛЕНИЕ"],
            DECREE: ["УКАЗ", "ГУБЕРНАТОРА КАЛИНИНГРАДСКОЙ ОБЛАСТИ"],
        }
        for template, heading in headings.items():
            with self.subTest(template=template):
                status, headers, body = await self.exchange(
                    f"{CATALOG_URL}/{template}/versions/v1/render", PAYLOAD,
                )
                self.assertEqual(status, 200)
                self.assertEqual(headers[b"content-type"], DOCX_MEDIA_TYPE.encode())
                self.assertEqual(headers[b"content-disposition"], f'attachment; filename="{template}-v1.docx"'.encode())
                document = Document(BytesIO(body))
                paragraphs = [paragraph.text for paragraph in document.paragraphs]
                self.assertEqual(paragraphs[0], "ДЕМОНСТРАЦИОННЫЙ БЛАНК")
                self.assertEqual(paragraphs[1:3], heading)
                self.assertEqual(paragraphs[3].split(), ["от", "№"])
                self.assertEqual(paragraphs[5:], [PAYLOAD["title"], PAYLOAD["basis"], *PAYLOAD["points"]])
                self.assertEqual([p.style.name for p in document.paragraphs[-2:]], ["List Number", "List Number"])
                self.assertEqual(
                    [cell.text for cell in document.tables[0].rows[0].cells],
                    [PAYLOAD["signer"]["position"], "", PAYLOAD["signer"]["name"]],
                )
                self.assertEqual(document.tables[0]._tbl.getprevious(), document.paragraphs[-1]._p)
                with ZipFile(BytesIO(body)) as package:
                    self.assertIsNone(package.testzip())
                    self.assertNotIn(b"documentProtection", package.read("word/settings.xml"))
                    self.assertNotIn(b"{{", package.read("word/document.xml"))
                    self.assertIn(b' w:instr="PAGE"', package.read("word/header1.xml"))

    async def test_render_uses_selected_version_while_catalog_lists_highest_numeric_version(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copytree(DEFAULT_ROOT / RESOLUTION, root / RESOLUTION)
            for version in ("v2", "v10"):
                version_dir = root / RESOLUTION / version
                version_dir.mkdir()
                metadata = json.loads((DEFAULT_ROOT / RESOLUTION / "v1" / "metadata.json").read_text(encoding="utf-8"))
                metadata["version"] = version
                (version_dir / "metadata.json").write_text(json.dumps(metadata), encoding="utf-8")
                document = Document()
                document.add_paragraph(f"Версия {version}")
                document.add_paragraph("{{ title }}")
                document.save(version_dir / "template.docx")
            with patch.dict(os.environ, {"KANTKOD_TEMPLATES": str(root)}):
                _, _, body = await self.exchange(CATALOG_URL)
                self.assertEqual(json.loads(body)[0]["version"], "v10")
                status, _, body = await self.exchange(f"{CATALOG_URL}/{RESOLUTION}/versions/v2/render", PAYLOAD)
                self.assertEqual(status, 200)
                self.assertEqual([p.text for p in Document(BytesIO(body)).paragraphs], ["Версия v2", PAYLOAD["title"]])

    async def test_unknown_id_and_version_return_404_for_schema_and_render(self):
        for path in (f"{CATALOG_URL}/unknown/versions/v1", f"{CATALOG_URL}/{DECREE}/versions/v42"):
            with self.subTest(path=path):
                self.assertEqual((await self.exchange(path))[0], 404)
                self.assertEqual((await self.exchange(f"{path}/render", PAYLOAD))[0], 404)

    async def test_invalid_fields_return_422_with_field_locations(self):
        url = f"{CATALOG_URL}/{RESOLUTION}/versions/v1/render"
        invalid = {**PAYLOAD, "title": "   ", "basis": "\x00", "date": "2026-99-99", "points": [""],
                   "signer": {"position": "Губернатор области"}}
        status, _, body = await self.exchange(url, invalid)
        self.assertEqual(status, 422)
        self.assertEqual({tuple(issue["loc"]) for issue in json.loads(body)["detail"]}, {
            ("body", "title"), ("body", "basis"), ("body", "date"), ("body", "points", 0), ("body", "signer", "name"),
        })
        status, _, body = await self.exchange(url, {**PAYLOAD, "points": []})
        self.assertEqual(status, 422)
        self.assertEqual(json.loads(body)["detail"][0]["loc"], ["body", "points"])

    async def test_supplied_date_and_number_are_rendered(self):
        status, _, body = await self.exchange(
            f"{CATALOG_URL}/{DECREE}/versions/v1/render", {**PAYLOAD, "date": "2026-12-04", "number": "23-р"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(Document(BytesIO(body)).paragraphs[3].text, "от 04.12.2026 № 23-р")
