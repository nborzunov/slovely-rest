from __future__ import annotations

from chatty_rest.api.app import create_app
from chatty_rest.core.analytics import (
    EVENT_CATALOG,
    validate_event_metadata,
)
from chatty_rest.main import build_state
from chatty_rest.models import CorrectionResult, MessageResponse, PipelineTimings
from fastapi.testclient import TestClient


def test_event_catalog_contains_required_release_events() -> None:
    required = {
        name
        for name, definition in EVENT_CATALOG.items()
        if definition.required_for_release
    }
    assert {"message.sent", "feature.exposed", "admin.config.updated"} <= required


def test_event_metadata_rejects_unknown_event() -> None:
    try:
        validate_event_metadata("missing.event", {})
    except ValueError as exc:
        assert "Unknown analytics event" in str(exc)
    else:
        raise AssertionError("Expected unknown event to fail validation")


def test_event_metadata_rejects_disallowed_key() -> None:
    try:
        validate_event_metadata("message.sent", {"unexpected": "value"})
    except ValueError as exc:
        assert "unexpected" in str(exc)
    else:
        raise AssertionError("Expected disallowed metadata key to fail validation")


def test_event_metadata_rejects_sensitive_key() -> None:
    try:
        validate_event_metadata("message.sent", {"raw_text": "zdravo"})
    except ValueError as exc:
        assert "Sensitive analytics metadata" in str(exc)
    else:
        raise AssertionError("Expected sensitive metadata key to fail validation")


def test_practice_outcome_metadata_allowlist() -> None:
    safe = validate_event_metadata(
        "practice.outcome",
        {
            "input_source": "voice",
            "status": "completed",
            "latency_bucket": "2s_5s",
            "latency_ms": 3200,
            "correction_succeeded": True,
            "tts_succeeded": True,
        },
    )
    assert safe["status"] == "completed"


def test_practice_outcome_rejects_raw_text() -> None:
    try:
        validate_event_metadata(
            "practice.outcome",
            {"status": "completed", "raw_text": "zdravo"},
        )
    except ValueError as exc:
        assert "Sensitive analytics metadata" in str(exc)
    else:
        raise AssertionError("Expected raw practice text to fail validation")


def test_analytics_event_api_round_trip(settings, store) -> None:
    state = build_state(settings)
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}
    created = client.post(
        "/v1/analytics/events",
        headers=headers,
        json={
            "event_name": "message.sent",
            "source_service": "chatty-telegram",
            "user_id": 12345,
            "feature_key": "reply-copy-test",
            "metadata": {"input_source": "text", "record_usage": True},
        },
    )
    assert created.status_code == 200
    assert created.json()["id"] > 0

    listed = client.get(
        "/v1/admin/analytics/events",
        headers=headers,
        params={"event_name": "message.sent", "feature_key": "reply-copy-test"},
    )
    assert listed.status_code == 200
    body = listed.json()
    assert body["total"] == 1
    assert body["events"][0]["user_id"] == 12345


def test_analytics_event_api_rejects_invalid_metadata(settings, store) -> None:
    state = build_state(settings)
    client = TestClient(create_app(state))
    response = client.post(
        "/v1/analytics/events",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        json={
            "event_name": "message.sent",
            "source_service": "chatty-telegram",
            "metadata": {"raw_text": "sensitive"},
        },
    )
    assert response.status_code == 400


def test_billable_message_is_mirrored_to_analytics(settings, store, monkeypatch) -> None:
    store.upsert_user(12345, username="ana")
    state = build_state(settings)

    async def fake_handle_user_message(*args, **kwargs):
        return MessageResponse(
            correction=CorrectionResult(original="zdravo", corrected="Zdravo."),
            reply="Zdravo!",
            timings=PipelineTimings(correction_ms=12),
        )

    monkeypatch.setattr(
        state.message_service,
        "handle_user_message",
        fake_handle_user_message,
    )
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}

    response = client.post(
        "/v1/messages",
        headers=headers,
        params={"user_id": 12345},
        json={
            "text": "zdravo",
            "correction_mode": "auto",
            "input_source": "text",
            "record_usage": True,
        },
    )

    assert response.status_code == 200
    assert store.count_user_messages(12345) == 1
    events, total = store.list_analytics_events(
        event_name="message.sent",
        user_id=12345,
    )
    assert total == 1
    assert events[0]["metadata"]["record_usage"] is True


def test_provider_and_integration_logs_emit_analytics(store) -> None:
    store.log_llm(
        user_id=12345,
        pass_type="correction",
        model="gpt-test",
        latency_ms=42,
        input_preview="input",
        output_preview="output",
        request_id="telegram:12345:1:text",
        practice_turn_id=77,
    )
    store.log_integration_error(
        user_id=12345,
        step="correction",
        provider="openai",
        error_type="TimeoutError",
        error_message="timeout",
        request_id="telegram:12345:1:text",
        practice_turn_id=77,
    )

    provider_events, provider_total = store.list_analytics_events(
        event_name="provider.call",
        user_id=12345,
    )
    error_events, error_total = store.list_analytics_events(
        event_name="integration.error",
        user_id=12345,
    )

    assert provider_total == 1
    assert provider_events[0]["metadata"]["model"] == "gpt-test"
    assert provider_events[0]["request_id"] == "telegram:12345:1:text"
    assert provider_events[0]["practice_turn_id"] == 77
    assert error_total == 1
    assert error_events[0]["metadata"]["error_type"] == "TimeoutError"
    assert error_events[0]["request_id"] == "telegram:12345:1:text"
    assert error_events[0]["practice_turn_id"] == 77


def test_fallback_rows_are_reported_as_warnings_not_failures(store) -> None:
    store.log_integration_error(
        user_id=12345,
        step="conversation",
        provider="gemini",
        error_type="FallbackUsed",
        error_message="used openai",
    )
    store.log_integration_error(
        user_id=12345,
        step="conversation",
        provider="gemini",
        error_type="LLMProviderError",
        error_message="failed",
    )

    errors, total = store.list_integration_errors()
    step_totals = store.integration_error_step_totals()
    grouped_stats = store.integration_error_stats()
    warnings = store.integration_fallback_warnings()

    assert total == 1
    assert errors[0]["error_type"] == "LLMProviderError"
    assert step_totals == [{"step": "conversation", "count": 1}]
    assert grouped_stats[0]["error_type"] == "LLMProviderError"
    assert len(warnings) == 1
    assert warnings[0]["error_type"] == "FallbackUsed"
