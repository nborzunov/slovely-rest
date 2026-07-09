from __future__ import annotations

from chatty_rest.api.app import create_app
from chatty_rest.core.feature_catalog import SYSTEM_FEATURE_FLAGS
from chatty_rest.core.rollouts import stable_bucket
from chatty_rest.main import build_state
from fastapi.testclient import TestClient


def test_stable_bucket_is_repeatable() -> None:
    first = stable_bucket(user_id=12345, key="new-onboarding", salt="v1")
    second = stable_bucket(user_id=12345, key="new-onboarding", salt="v1")
    different = stable_bucket(user_id=12345, key="other-feature", salt="v1")
    assert first == second
    assert 0 <= first < 10000
    assert first != different


def test_system_feature_flags_are_seeded_without_overwriting_admin_values(
    settings, store
) -> None:
    store.upsert_feature_flag(
        key="command-level-settings",
        name="Custom level control",
        description="Admin edited",
        enabled=False,
        rollout_percentage=0,
        default_variant_key=None,
        owner="ops",
        assignment_salt="admin",
    )
    store.archive_feature_flag("command-level-settings")

    build_state(settings)
    flags = {flag["key"]: flag for flag in store.list_feature_flags()}

    assert {flag.key for flag in SYSTEM_FEATURE_FLAGS} <= set(flags)
    assert flags["command-level-settings"]["name"] == "Custom level control"
    assert flags["command-level-settings"]["enabled"] is False
    assert float(flags["command-level-settings"]["rollout_percentage"]) == 0
    assert flags["command-level-settings"]["owner"] == "ops"
    assert flags["command-level-settings"]["archived_at"] is None


def test_feature_evaluation_persists_assignment(settings, store) -> None:
    store.upsert_feature_flag(
        key="new-onboarding",
        name="New onboarding",
        enabled=True,
        rollout_percentage=100,
        default_variant_key="on",
    )
    state = build_state(settings)

    first = state.rollouts.evaluate(user_id=12345, feature_key="new-onboarding")
    second = state.rollouts.evaluate(user_id=12345, feature_key="new-onboarding")

    assert first.enabled is True
    assert first.assignment_id == second.assignment_id
    assert second.variant_key == "on"


def test_feature_exposure_records_event(settings, store) -> None:
    store.upsert_feature_flag(
        key="reply-copy-test",
        name="Reply copy test",
        enabled=True,
        rollout_percentage=100,
        default_variant_key="control",
    )
    state = build_state(settings)
    decision = state.rollouts.evaluate(user_id=12345, feature_key="reply-copy-test")
    exposure_id = state.rollouts.record_exposure(
        user_id=12345,
        decision=decision,
        surface="bot",
    )
    events, total = store.list_analytics_events(
        event_name="feature.exposed",
        user_id=12345,
    )

    assert exposure_id > 0
    assert total == 1
    assert events[0]["feature_key"] == "reply-copy-test"


def test_running_experiment_assigns_variant_and_reports(settings, store) -> None:
    store.upsert_feature_flag(
        key="reply-copy-test",
        name="Reply copy test",
        enabled=True,
        rollout_percentage=100,
        default_variant_key="control",
    )
    store.upsert_experiment(
        key="reply-copy-exp",
        feature_key="reply-copy-test",
        name="Reply copy experiment",
        status="running",
        primary_metric_key="message.sent",
        primary_event_name="message.sent",
    )
    store.upsert_experiment_variant(
        experiment_key="reply-copy-exp",
        variant_key="A",
        name="Control",
        weight=50,
    )
    store.upsert_experiment_variant(
        experiment_key="reply-copy-exp",
        variant_key="B",
        name="Variant",
        weight=50,
    )
    state = build_state(settings)

    decision = state.rollouts.evaluate(user_id=12345, feature_key="reply-copy-test")
    exposure_id = state.rollouts.record_exposure(user_id=12345, decision=decision)
    store.insert_analytics_event(
        event_name="message.sent",
        occurred_at=events_now(),
        source_service="chatty-rest",
        user_id=12345,
        feature_key="reply-copy-test",
        experiment_key="reply-copy-exp",
        variant_key=decision.variant_key,
        metadata={"input_source": "text", "record_usage": True},
    )
    store.insert_analytics_event(
        event_name="provider.call",
        occurred_at=events_now(),
        source_service="chatty-rest",
        user_id=12345,
        feature_key="reply-copy-test",
        experiment_key="reply-copy-exp",
        variant_key=decision.variant_key,
        metadata={
            "step": "correction",
            "provider": "llm",
            "model": "gpt-test",
            "latency_ms": 25,
            "status": "ok",
        },
    )

    report = store.experiment_report("reply-copy-exp")

    assert decision.experiment_key == "reply-copy-exp"
    assert decision.variant_key in {"A", "B"}
    assert exposure_id > 0
    assert sum(row["exposed_users"] for row in report) == 1
    assert sum(row["converted_users"] for row in report) == 1
    assert sum(row["avg_latency_ms"] for row in report) == 25


def test_feature_evaluation_and_exposure_api(settings, store) -> None:
    store.upsert_feature_flag(
        key="new-onboarding",
        name="New onboarding",
        enabled=True,
        rollout_percentage=100,
        default_variant_key="on",
    )
    state = build_state(settings)
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}

    evaluated = client.get(
        "/v1/features/new-onboarding/evaluate",
        headers=headers,
        params={"user_id": 12345},
    )
    exposed = client.post(
        "/v1/features/new-onboarding/exposures",
        headers=headers,
        json={"user_id": 12345, "surface": "bot"},
    )

    assert evaluated.status_code == 200
    assert evaluated.json()["enabled"] is True
    assert exposed.status_code == 200
    assert exposed.json()["exposure_id"] > 0


def events_now():
    from datetime import datetime, timezone

    return datetime.now(timezone.utc)
