"""Chat title checks use synthetic messages and a stubbed model."""
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend import deepseek, main


class ChatTitleTest(unittest.TestCase):
    def test_api_consent_availability_and_failure(self):
        with TestClient(main.app) as client, patch("backend.deepseek.live_available", return_value=True), patch(
            "backend.deepseek.request_chat_title", return_value="Срок ответа"
        ) as model:
            url = "/api/v1/scenarios/chat/title"
            self.assertEqual(client.post(url, json={"text": "Срок ответа?", "approved": False}).status_code, 403)
            model.assert_not_called()
            self.assertEqual(client.post(url, json={"text": "  ", "approved": True}).status_code, 422)
            response = client.post(url, json={"text": "Срок ответа?", "approved": True})
            self.assertEqual(response.json(), {"text": "Срок ответа"})
            model.assert_called_once_with("Срок ответа?")
            model.side_effect = deepseek.IncompleteModelResponse("empty")
            self.assertEqual(client.post(url, json={"text": "Вопрос", "approved": True}).status_code, 502)
        with TestClient(main.app) as client, patch("backend.deepseek.live_available", return_value=False):
            self.assertEqual(client.post(url, json={"text": "Вопрос", "approved": True}).status_code, 503)

    def test_title_normalization_and_empty_response(self):
        with patch("backend.deepseek.live_available", return_value=True), patch(
            "backend.deepseek._completion", return_value={"content": ' «Срок\nответа» '}
        ) as completion:
            self.assertEqual(deepseek.request_chat_title("Вопрос"), "Срок ответа")
            self.assertEqual(completion.call_args.args[0]["messages"][1]["content"], "Вопрос")
            completion.return_value = {"content": "  "}
            with self.assertRaises(deepseek.IncompleteModelResponse):
                deepseek.request_chat_title("Вопрос")


if __name__ == "__main__":
    unittest.main()
