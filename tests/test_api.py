from __future__ import annotations

from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from chatty_rest.models import MessageResponse
from fastapi.testclient import TestClient


def test_health_no_auth(settings):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_readiness_no_auth_exposes_dependency_status(settings):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get("/ready")
    assert r.status_code == 200
    body = r.json()
    assert body["ready"] is True
    assert body["status"] == "ready"
    dependency_names = {item["name"] for item in body["dependencies"]}
    assert {"postgresql", "migrations", "scoped_service_tokens", "stt_worker"}.issubset(
        dependency_names
    )


def test_v1_requires_auth(settings):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get("/v1/users/1/access")
    assert r.status_code == 401


def test_v1_access_with_token(settings, store):
    store.upsert_user(1, username="u")
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get(
        "/v1/users/1/access",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert r.status_code == 200
    assert r.json()["allowed"] is True


def test_telegram_scoped_token_cannot_call_admin(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get(
        "/v1/admin/dashboard",
        headers={"Authorization": f"Bearer {settings.telegram_rest_api_token}"},
    )
    assert r.status_code == 403


def test_admin_scoped_token_can_call_admin(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get(
        "/v1/admin/dashboard",
        headers={"Authorization": f"Bearer {settings.admin_rest_api_token}"},
    )
    assert r.status_code == 200


def test_admin_ops_contracts(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.admin_rest_api_token}"}

    health = client.get("/v1/admin/ops/health", headers=headers)
    assert health.status_code == 200
    assert "readiness" in health.json()
    assert "architecture_health" in health.json()

    trace = client.get(
        "/v1/admin/ops/request-trace",
        headers=headers,
        params={"request_id": "telegram:1:2:text"},
    )
    assert trace.status_code == 200
    assert trace.json()["request_id"] == "telegram:1:2:text"
    assert trace.json()["sensitive_payloads_hidden"] is True


def test_message_text_limit_rejects_before_pipeline(settings, store):
    state = build_state(settings)
    state.store.set_config("max_message_chars", "3")
    state.runtime_config.invalidate()
    client = TestClient(create_app(state))
    r = client.post(
        "/v1/messages",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"user_id": 1},
        json={
            "text": "predolgo",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": False,
        },
    )
    assert r.status_code == 413


def test_oversized_reply_audio_falls_back_to_text(settings, store, monkeypatch):
    store.upsert_user(1, username="u")
    state = build_state(settings)
    state.store.set_config("max_reply_audio_bytes", "3")
    state.runtime_config.invalidate()

    async def fake_handle_user_message(*args, **kwargs):
        return MessageResponse(reply="Zdravo!", reply_audio=b"too-large")

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message,
    )
    client = TestClient(create_app(state))
    r = client.post(
        "/v1/messages",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"user_id": 1},
        json={
            "text": "hej",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": False,
        },
    )
    body = r.json()
    assert r.status_code == 200
    assert body["reply"] == "Zdravo!"
    assert body["reply_audio_base64"] is None
    assert body["tts_failed"] is True
