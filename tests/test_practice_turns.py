from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from chatty_rest.models import MessageResponse
from fastapi.testclient import TestClient


def test_concurrent_atomic_admission_respects_limit(settings, store) -> None:
    state = build_state(settings)
    user = state.store.upsert_user(501, username="ana")
    state.store.set_config("rate_limit_short_count", "1")
    state.runtime_config.invalidate()

    def admit(key: str) -> bool:
        result = state.access_control.admit_billable_usage(
            user,
            "message",
            input_source="text",
            request_id=f"req-{key}",
            idempotency_key=key,
        )
        return bool(result["allowed"])

    with ThreadPoolExecutor(max_workers=2) as executor:
        results = list(executor.map(admit, ("a", "b")))

    assert sorted(results) == [False, True]
    assert state.store.count_user_messages(501) == 1
    state.store.close()


def test_message_retry_with_same_idempotency_key_does_not_double_charge(
    settings,
    store,
    monkeypatch,
) -> None:
    state = build_state(settings)
    state.store.upsert_user(502, username="bor")
    calls = 0

    async def fake_handle_user_message(*args, **kwargs):
        nonlocal calls
        calls += 1
        return MessageResponse(reply="Zdravo!")

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message,
    )
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}
    payload = {
        "text": "zdravo",
        "correction_mode": "auto",
        "input_source": "text",
        "record_usage": True,
        "request_id": "telegram:1:10:text",
        "idempotency_key": "telegram:1:10:text",
    }

    first = client.post(
        "/v1/messages",
        headers=headers,
        params={"user_id": 502},
        json=payload,
    )
    second = client.post(
        "/v1/messages",
        headers=headers,
        params={"user_id": 502},
        json=payload,
    )

    assert first.status_code == 200
    assert first.json()["request_id"] == "telegram:1:10:text"
    assert first.json()["practice_turn_status"] == "completed"
    assert second.status_code == 200
    assert second.json()["idempotent_replay"] is True
    assert second.json()["practice_turn_status"] == "completed"
    assert second.json()["reply"] == "Zdravo!"
    assert second.json()["replay_status"] == "retained"
    assert calls == 1
    assert state.store.count_user_messages(502) == 1
    state.store.close()


def test_completed_retry_after_replay_expiry_returns_safe_status(
    settings,
    store,
    monkeypatch,
) -> None:
    state = build_state(settings)
    state.store.upsert_user(504, username="expired")
    calls = 0

    async def fake_handle_user_message(*args, **kwargs):
        nonlocal calls
        calls += 1
        return MessageResponse(reply="Shranjeno.")

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message,
    )
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}
    payload = {
        "text": "zivjo",
        "correction_mode": "auto",
        "input_source": "text",
        "record_usage": True,
        "request_id": "telegram:504:1:text",
        "idempotency_key": "telegram:504:1:text",
    }

    first = client.post(
        "/v1/messages",
        headers=headers,
        params={"user_id": 504},
        json=payload,
    )
    practice_turn_id = int(first.json()["practice_turn_id"])
    state.store.upsert_practice_replay_summary(
        practice_turn_id=practice_turn_id,
        request_id="telegram:504:1:text",
        user_id=504,
        status="completed",
        reply_text="Shranjeno.",
        retained_until=datetime.now(timezone.utc) - timedelta(seconds=1),
    )

    second = client.post(
        "/v1/messages",
        headers=headers,
        params={"user_id": 504},
        json=payload,
    )

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json()["idempotent_replay"] is True
    assert second.json()["replay_status"] == "expired"
    assert second.json()["practice_turn_status"] == "completed"
    assert calls == 1
    state.store.close()


def test_message_without_request_id_gets_generated_id(
    settings,
    store,
    monkeypatch,
) -> None:
    state = build_state(settings)
    state.store.upsert_user(503, username="generated")

    async def fake_handle_user_message(*args, **kwargs):
        return MessageResponse(reply="Dober dan!")

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message,
    )
    client = TestClient(create_app(state))
    response = client.post(
        "/v1/messages",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"user_id": 503},
        json={
            "text": "dan",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": True,
        },
    )

    body = response.json()
    assert response.status_code == 200
    assert body["request_id"]
    assert body["reply"] == "Dober dan!"
    trace = state.store.get_request_trace(body["request_id"])
    assert trace["practice_turn"]["request_id"] == body["request_id"]
    state.store.close()


def test_deadline_budgeting_and_provider_flow(settings, store, monkeypatch) -> None:
    state = build_state(settings)
    state.store.upsert_user(505, username="deadline-test")
    us = state.store.get_or_create_settings(505)
    us.pronouns = "they"
    state.store.save_settings(us)

    # 1. Test composed budget preservation
    async def fake_handle_user_message_check_deadline(*args, **kwargs):
        request_context = kwargs.get("request_context")
        assert request_context is not None
        assert request_context.caller_timeout_ms == 2000  # composed minimum
        return MessageResponse(reply="Preserved deadline.", tts_failed=False)

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message_check_deadline,
    )
    client = TestClient(create_app(state))
    response = client.post(
        "/v1/messages",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"user_id": 505},
        json={
            "text": "test",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": True,
            "caller_timeout_ms": 2000,
        },
    )
    print("RESPONSE TEXT:", response.text)
    assert response.status_code == 200

    # 2. Test TTS degradation due to timeout budget exhaustion
    monkeypatch.undo()

    async def fake_llm_complete(*args, **kwargs):
        ctx = kwargs.get("request_context")
        if ctx is not None:
            ctx.deadline_at = datetime.now(timezone.utc) + timedelta(milliseconds=100)
        from chatty_rest.llm.base import LLMResponse
        return LLMResponse(content="Zdravo!", model="test-model", latency_ms=10)

    async def fake_correction_run(*args, **kwargs):
        from chatty_rest.pipeline.correction import CorrectionResult
        return CorrectionResult(original="test", corrected="test", mistakes=[])

    monkeypatch.setattr(state.message_service._conversation._provider, "complete", fake_llm_complete)
    monkeypatch.setattr(state.message_service._correction, "run_async", fake_correction_run)

    state.store.set_config("practice_turn_min_tts_budget_ms", "1000")
    state.runtime_config.invalidate()

    client = TestClient(create_app(state))
    response = client.post(
        "/v1/messages",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"user_id": 505},
        json={
            "text": "test-tts-degrade",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": True,
            "caller_timeout_ms": 5000,
        },
    )
    print("SECOND RESPONSE TEXT:", response.text)
    assert response.status_code == 200
    body = response.json()
    assert body["voice_degraded"] is True
    assert body["practice_turn_status"] == "degraded"

    state.store.close()
