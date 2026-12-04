import asyncio
import hashlib
import json
import os
import threading
import unittest
from contextlib import ExitStack
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

from backend import main
from backend.core.filing import CaseCreate, assign, case_catalog, create_case
from backend.core.library import generated_ocr_path, get_library, library_path
from backend.deepseek import ModelResponse, ModelUnavailable
from backend.schemas import AnalysisResult


ANALYSES_URL = "/api/v1/analyses"
PDF_URL = "/api/v1/library/complete/pdf"
# These bytes are served by the source route. Only physical page counting is stubbed.
PDF_BYTES = b"%PDF-1.4\n% Synthetic API test payload\n%%EOF\n"


class CompletenessApiTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        fixtures = ExitStack()
        self.addCleanup(fixtures.close)
        root = Path(fixtures.enter_context(TemporaryDirectory()))
        manifest = self.write_library(root)
        fixtures.enter_context(patch.dict(os.environ, {"KANTKOD_LIBRARY": str(manifest)}))
        for name in ("analyses", "mock_results"):
            fixtures.enter_context(patch.object(main, name, {}))
        fixtures.enter_context(patch.object(main, "failed_analyses", set()))
        fixtures.enter_context(patch("backend.main.pdf_page_count", return_value=3))
        get_library.cache_clear()
        self.addCleanup(get_library.cache_clear)
        self.page_count = fixtures.enter_context(
            patch("backend.checks.completeness.pdf_page_count", return_value=3)
        )

    def write_library(self, root):
        (root / "synthetic.pdf").write_bytes(PDF_BYTES)
        sha256 = hashlib.sha256(PDF_BYTES).hexdigest()

        pages = [
            {"number": 1, "fragments": [
                {"fragment_id": "act-title", "line": 1, "text": "Постановление № 42"},
                {"fragment_id": "ref-1", "line": 2, "text": "согласно приложению № 1"},
                {"fragment_id": "ref-2", "line": 3, "text": "согласно приложению № 2"},
            ]},
            {"number": 2, "fragments": [
                {"fragment_id": "heading-1", "line": 1, "text": "Приложение № 1 к постановлению № 42"},
            ]},
            {"number": 3, "fragments": [
                {"fragment_id": "last-page", "line": 1, "text": "Конец синтетического документа"},
            ]},
        ]
        packet = {
            "sha256": sha256,
            "reviewed_pages": [1, 2, 3],
            "heading_inventory_complete": True,
            "references": [
                {"fragment_ids": ["ref-1"], "parent_id": "act"},
                {"fragment_ids": ["ref-2"], "parent_id": "act"},
            ],
            "headings": [{"fragment_ids": ["heading-1"], "parent_id": "act"}],
            "proposal": {
                "matches": [{"reference_id": "ref-1", "appendix_id": "heading-1"}],
                "unmatched_reference_ids": ["ref-2"],
            },
        }
        documents = []
        for document_id, indexed_pages in (("complete", pages), ("incomplete", pages[:2]), ("unindexed", [])):
            card = {"id": document_id, "title": "Синтетическое постановление", "number": "42", "pdf": "synthetic.pdf"}
            if indexed_pages:
                card["ocr"] = f"{document_id}.ocr.json"
                card["appendix_check"] = f"{document_id}.check.json"
                self.write_json(root / card["ocr"], {
                    "source": "synthetic.pdf", "sha256": sha256, "pages": indexed_pages,
                })
                self.write_json(root / card["appendix_check"], packet)
            documents.append(card)
        for document_id, approved in (("auto", []), ("live", ["ref-1", "ref-2", "heading-1"])):
            documents.append({
                **documents[0], "id": document_id, "number": None, "appendix_check": None,
                "approved_fragment_ids": approved,
            })
        manifest = root / "library.json"
        self.write_json(manifest, documents)
        return manifest

    @staticmethod
    def write_json(path, value):
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    def request(self, path, *, dataset_id=None, payload=None, query=b""):
        if dataset_id is not None:
            payload = {"dataset_id": dataset_id}
        method = "POST" if payload is not None else "GET"
        body = json.dumps(payload).encode("utf-8") if payload is not None else b""
        scope = {
            "type": "http",
            "asgi": {"version": "3.0", "spec_version": "2.4"},
            "http_version": "1.1",
            "method": method,
            "scheme": "http",
            "path": path,
            "raw_path": path.encode("ascii"),
            "query_string": query,
            "root_path": "",
            "headers": [(b"content-type", b"application/json")],
            "server": ("test", 80),
            "client": ("test", 12345),
        }
        received_body = asyncio.get_running_loop().create_future()
        chunks = []
        response = {}
        request_sent = False

        async def receive():
            nonlocal request_sent
            if not request_sent:
                request_sent = True
                return {"type": "http.request", "body": body, "more_body": False}
            await asyncio.shield(received_body)
            return {"type": "http.disconnect"}

        async def send(message):
            if message["type"] == "http.response.start":
                response.update(status=message["status"], headers=dict(message.get("headers", [])))
            elif message["type"] == "http.response.body":
                chunks.append(message.get("body", b""))
                if not message.get("more_body", False):
                    response["body"] = b"".join(chunks)
                    received_body.set_result(response)

        task = asyncio.create_task(main.app(scope, receive, send))
        return task, received_body

    async def exchange(self, path, *, dataset_id=None, payload=None, query=b""):
        task, response = self.request(path, dataset_id=dataset_id, payload=payload, query=query)
        await asyncio.wait_for(task, timeout=5)
        return response.result()

    async def completed_result(self, dataset_id, *, allow_model=False):
        query = b"allow_model=true" if allow_model else b""
        started = await self.exchange(ANALYSES_URL, dataset_id=dataset_id, query=query)
        self.assertEqual(started["status"], 202)
        run = json.loads(started["body"])
        self.assertEqual(run["state"], "running")
        response = await self.exchange(f"{ANALYSES_URL}/{run['analysis_id']}/result")
        self.assertEqual(response["status"], 200)
        return json.loads(response["body"])

    async def test_running_then_completed_with_distinct_row_statuses(self):
        finish_counting = threading.Event()

        def wait_for_release(_path):
            if not finish_counting.wait(5):
                raise TimeoutError("The test did not release physical page counting")
            return 3

        self.page_count.side_effect = wait_for_release
        worker, response = self.request(ANALYSES_URL, dataset_id="complete")
        try:
            started = await asyncio.wait_for(response, timeout=5)
            self.assertEqual(started["status"], 202)
            run = json.loads(started["body"])
            run_url = f"{ANALYSES_URL}/{run['analysis_id']}"
            self.assertEqual(run["state"], "running")
            self.assertEqual(run["dataset_id"], "complete")
            self.assertIs(run["mock"], True)
            self.assertNotIn("checks", run)

            pending = await self.exchange(f"{run_url}/result")
            self.assertEqual(pending["status"], 202)
            self.assertEqual(json.loads(pending["body"]), run)
            self.assertEqual(json.loads((await self.exchange(run_url))["body"]), run)
        finally:
            finish_counting.set()
            await asyncio.wait_for(worker, timeout=5)

        state = await self.exchange(run_url)
        self.assertEqual(state["status"], 200)
        self.assertEqual(json.loads(state["body"]), {**run, "state": "completed"})
        response = await self.exchange(f"{run_url}/result")
        self.assertEqual(response["status"], 200)
        result = json.loads(response["body"])
        self.assertEqual(result["analysis_id"], run["analysis_id"])
        self.assertEqual(result["dataset_id"], run["dataset_id"])
        self.assertIs(result["mock"], True)
        self.assertNotIn("state", result)

        match, absent = result["checks"]
        self.assertEqual((match["status"], match["found_page"]), ("pass", 2))
        self.assertEqual((absent["status"], absent["found_page"]), ("mismatch", None))
        self.assertEqual(
            [(item["side"], item["fragment_id"], item["pdf_url"]) for item in match["evidence"]],
            [("reference", "ref-1", f"{PDF_URL}#page=1"), ("appendix", "heading-1", f"{PDF_URL}#page=2")],
        )
        self.assertEqual(absent["evidence"][-1]["side"], "context")
        self.assertEqual(absent["evidence"][-1]["pdf_url"], PDF_URL)
        self.page_count.assert_called_once()

        source = await self.exchange(PDF_URL)
        self.assertEqual(source["status"], 200)
        self.assertEqual(source["headers"][b"content-type"], b"application/pdf")
        self.assertEqual(source["body"], PDF_BYTES)

    async def test_missing_ocr_and_partial_ocr_give_review_reasons(self):
        result = await self.completed_result("unindexed")
        row, = result["checks"]
        self.assertEqual(row["status"], "needs_review")
        self.assertIn("нет сохранённого OCR", row["reason"])
        self.page_count.assert_not_called()

        result = await self.completed_result("incomplete")
        self.assertIs(result["mock"], True)
        self.assertEqual([row["status"] for row in result["checks"]], ["needs_review", "needs_review"])
        for row in result["checks"]:
            self.assertIsNone(row["found_page"])
            self.assertIn("страницах PDF 3", row["reason"])
        self.page_count.assert_called_once()

    async def test_saved_result_is_shared_only_for_current_ocr(self):
        case = create_case(CaseCreate(index="TEST-1", title="Учебное дело", retention="5 лет"))
        other = create_case(CaseCreate(index="TEST-2", title="Контрольное дело", retention="5 лет"))
        catalog = case_catalog()
        assign(get_library()["incomplete"], catalog[case.id])
        assign(get_library()["auto"], catalog[other.id])
        document_url = "/api/v1/library/incomplete/completeness"
        case_url = f"/api/v1/library/cases/{case.id}"
        initial = await self.completed_result("incomplete")
        # A new API process has no active runs or cached library documents.
        main.analyses.clear()
        get_library.cache_clear()
        by_id = await self.exchange(f"{ANALYSES_URL}/{initial['analysis_id']}/result")
        self.assertEqual(json.loads(by_id["body"]), initial)
        review = await self.exchange(document_url)
        self.assertEqual(json.loads(review["body"]), {
            "result": initial, "stale": False, "total_pages": 3, "missing_pages": [3],
        })
        summary = await self.exchange(f"{case_url}/completeness")
        self.assertEqual(json.loads(summary["body"])["incomplete"]["needs_review"], 2)

        archive = await self.exchange(f"{case_url}/archive", payload={"checks": True})
        self.assertEqual(archive["status"], 200)
        with ZipFile(BytesIO(archive["body"])) as bundle:
            inventory, = json.loads(bundle.read("inventory.json"))["cases"]
            original, = inventory["documents"]
            self.assertEqual((inventory["id"], original["id"]), (case.id, "incomplete"))
            self.assertEqual(bundle.read(original["path"]), PDF_BYTES)
            detail, = json.loads(bundle.read("case-details.json"))["documents"]
            run, = detail["completeness"]["runs"]
            self.assertEqual(run["result"]["analysis_id"], initial["analysis_id"])
            self.assertEqual([row["status"] for row in run["result"]["checks"]], ["needs_review", "needs_review"])

        # OCR now includes page 3 for the same, byte-identical PDF.
        fresh_ocr = json.loads((library_path().parent / "complete.ocr.json").read_text(encoding="utf-8"))
        output = generated_ocr_path("incomplete")
        output.parent.mkdir()
        self.write_json(output, fresh_ocr)
        review = await self.exchange(document_url)
        self.assertEqual(json.loads(review["body"]), {
            "result": None, "stale": True, "total_pages": 3, "missing_pages": [],
        })
        summary = await self.exchange(f"{case_url}/completeness")
        self.assertEqual(json.loads(summary["body"])["incomplete"]["state"], "stale")
        options = await self.exchange(f"{case_url}/archive/options")
        self.assertFalse(json.loads(options["body"])["checks"])

        fresh = await self.completed_result("incomplete")
        self.assertNotEqual(fresh["analysis_id"], initial["analysis_id"])
        archive = await self.exchange(f"{case_url}/archive", payload={"checks": True})
        with ZipFile(BytesIO(archive["body"])) as bundle:
            detail, = json.loads(bundle.read("case-details.json"))["documents"]
            run, = detail["completeness"]["runs"]
            self.assertEqual(run["result"]["analysis_id"], fresh["analysis_id"])
            self.assertEqual([row["status"] for row in run["result"]["checks"]], ["pass", "mismatch"])

    async def test_new_pdf_has_positive_proof_but_no_automatic_absence(self):
        result = await self.completed_result("auto")
        found, review = result["checks"]
        self.assertEqual((found["status"], found["found_page"]), ("pass", 2))
        self.assertEqual([item["side"] for item in found["evidence"]], ["reference", "appendix"])
        self.assertEqual(review["status"], "needs_review")
        self.assertIn("Отсутствие приложения требует ручной сверки", review["reason"])

    async def test_live_request_requires_approval_and_remains_subject_to_rules(self):
        model_response = ModelResponse(mock=False, data={
            "matches": [{"reference_id": "ref-2", "appendix_id": "heading-1"}],
            "unmatched_reference_ids": ["ref-1"],
        })
        with patch.dict(os.environ, {"DEEPSEEK_MODE": "live", "DEEPSEEK_DATA_TRANSFER_APPROVED": "true"}), (
            patch("backend.checks.completeness.request_json", return_value=model_response)
        ) as model:
            await self.completed_result("auto", allow_model=True)
            await self.completed_result("live")
            model.assert_not_called()
            result = await self.completed_result("live", allow_model=True)
            model.assert_called_once()
            self.assertEqual([item.fragment_id for item in model.call_args.args[0]], ["ref-1", "ref-2", "heading-1"])
            self.assertIs(result["mock"], False)
            self.assertEqual([row["status"] for row in result["checks"]], ["needs_review", "needs_review"])
            self.assertIn("отличается номер", result["checks"][1]["reason"])
            model.side_effect = ModelUnavailable("Unavailable")
            result = await self.completed_result("live", allow_model=True)
            self.assertTrue(all(row["status"] == "needs_review" and "DeepSeek" in row["reason"]
                                for row in result["checks"]))

    async def test_unknown_dataset_and_unknown_run_return_404(self):
        response = await self.exchange(ANALYSES_URL, dataset_id="unknown")
        self.assertEqual(response["status"], 404)
        for path in (f"{ANALYSES_URL}/unknown", f"{ANALYSES_URL}/unknown/result"):
            with self.subTest(path=path):
                self.assertEqual((await self.exchange(path))["status"], 404)

    async def test_legacy_fixture_still_round_trips_as_mock(self):
        fixture_path = Path(os.environ["KANTKOD_LIBRARY"]).with_name("result.mock.json")
        self.write_json(fixture_path, {
            "analysis_id": "fixture",
            "dataset_id": "legacy",
            "mock": True,
            "checks": [{
                "position": {"id": "legacy-reference", "label": "Синтетический комплект"},
                "characteristic": "Комплектность",
                "requirement": "Приложение № 1",
                "proposed_value": "Приложение № 1",
                "status": "needs_review",
                "reason": "Старая синтетическая строка",
                "evidence": [{
                    "side": "requirement", "fragment_id": "legacy-ref",
                    "source": "synthetic.pdf", "locator": "Страница PDF 1", "quote": "Приложение № 1",
                }],
            }],
        })
        fixture = AnalysisResult.model_validate_json(fixture_path.read_text(encoding="utf-8"))
        main.mock_results[fixture.dataset_id] = fixture

        result = await self.completed_result("legacy")
        self.assertIs(result["mock"], True)
        self.assertNotEqual(result["analysis_id"], "fixture")
        row, = result["checks"]
        self.assertEqual((row["expected_appendix"], row["found_page"]), ("Приложение № 1", None))
        self.assertEqual(row["evidence"][0]["side"], "reference")
        self.page_count.assert_not_called()


if __name__ == "__main__":
    unittest.main()
