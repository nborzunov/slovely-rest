from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from chatty_rest.core.store import Store


@pytest.fixture
def client(settings) -> TestClient:
    state = build_state(settings)
    app = create_app(state)
    return TestClient(app)


from unittest.mock import patch
from unittest.mock import MagicMock


def test_stt_eval_flow(client: TestClient, settings, store: Store) -> None:
    with patch("chatty_rest.core.eval_runner.run_stt_eval_benchmark") as mock_run:
        # 1. Trigger benchmark run
        payload = {
            "models": [
                {"provider": "gemini", "model": "gemini-2.5-flash"},
                {"provider": "openai", "model": "whisper-1"},
            ]
        }
        response = client.post(
            "/v1/admin/stt-eval/run",
            headers={"Authorization": f"Bearer {settings.rest_api_token}"},
            json=payload,
        )
        assert response.status_code == 200
        body = response.json()
        assert body["status"] == "ok"
        run_id = body["run_id"]
        assert mock_run.called

    # 2. List runs
    response = client.get(
        "/v1/admin/stt-eval/runs",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["total"] >= 1
    assert any(r["id"] == run_id for r in body["runs"])

    # 3. Get run details
    response = client.get(
        f"/v1/admin/stt-eval/runs/{run_id}",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["run_id"] == run_id

    # 4. Add a mock item directly via DB to test get items
    item_id = store.add_stt_eval_item(
        run_id=run_id,
        provider="openai",
        model="whisper-1",
        audio_file="pronunciation_sl_lepo_te_je_bilo_srečati.mp3",
        ground_truth="lepo te je bilo srečati",
        transcription="lepo te je bilo srecati",
        latency_ms=100,
        status="success",
        wer=0.2,
        cer=0.1,
        semantic_score=90,
    )

    # Get model items
    response = client.get(
        f"/v1/admin/stt-eval/runs/{run_id}/model/openai/whisper-1",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert len(body["items"]) == 1
    assert body["items"][0]["id"] == item_id

    # 5. Get latest evaluations
    response = client.get(
        "/v1/admin/stt-eval/latest",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert "latest_evals" in body
    assert "openai/whisper-1" in body["latest_evals"]
    assert body["latest_evals"]["openai/whisper-1"]["run_id"] == run_id

    # 6. Get model history
    response = client.get(
        "/v1/admin/stt-eval/history/openai/whisper-1",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert response.status_code == 200
    body = response.json()
    assert "history" in body
    assert len(body["history"]) == 1
    assert body["history"][0]["run_id"] == run_id
    assert body["history"][0]["avg_wer"] == 0.2


def test_list_gemini_models(client: TestClient, settings) -> None:
    payload = {
        "models": [
            {
                "name": "models/gemini-2.5-flash",
                "displayName": "Gemini 2.5 Flash",
                "supportedGenerationMethods": ["generateContent"],
            },
            {
                "name": "models/gemini-3.5-flash",
                "displayName": "Gemini 3.5 Flash",
                "supportedGenerationMethods": ["generateContent", "countTokens"],
            },
        ]
    }

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return payload

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def get(self, *args, **kwargs):
            return FakeResponse()

    with patch("chatty_rest.api.app.httpx.AsyncClient", lambda **kw: FakeClient()):
        response = client.get(
            "/v1/admin/stt-eval/gemini-models",
            headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        )

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2
    assert body["models"][0]["name"] == "models/gemini-2.5-flash"
    assert body["models"][0]["short_name"] == "gemini-2.5-flash"
