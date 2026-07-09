from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from chatty_rest.core.store import Store

SENSITIVE_METADATA_KEYS = frozenset(
    {
        "api_key",
        "authorization",
        "bot_token",
        "database_url",
        "message_text",
        "openai_api_key",
        "password",
        "raw_text",
        "session_secret",
        "token",
    }
)


@dataclass(frozen=True)
class EventDefinition:
    name: str
    owner: str
    description: str
    allowed_metadata_keys: frozenset[str]
    sensitivity: str = "internal"
    required_for_release: bool = False


EVENT_CATALOG: dict[str, EventDefinition] = {
    "user.started": EventDefinition(
        name="user.started",
        owner="product",
        description="A user starts or re-starts the bot.",
        allowed_metadata_keys=frozenset({"username_present", "ui_lang"}),
        required_for_release=True,
    ),
    "user.seen": EventDefinition(
        name="user.seen",
        owner="product",
        description="A Telegram user identity was observed.",
        allowed_metadata_keys=frozenset({"username_present", "first_name_present"}),
    ),
    "message.sent": EventDefinition(
        name="message.sent",
        owner="product",
        description="A user submitted a practice message.",
        allowed_metadata_keys=frozenset(
            {"input_source", "record_usage", "stt_ms", "correction_mode"}
        ),
        required_for_release=True,
    ),
    "practice.admitted": EventDefinition(
        name="practice.admitted",
        owner="product",
        description="A billable practice turn was admitted before provider work.",
        allowed_metadata_keys=frozenset({"input_source", "status"}),
        required_for_release=True,
    ),
    "practice.outcome": EventDefinition(
        name="practice.outcome",
        owner="product",
        description="A practice turn completed, failed, degraded, or was refunded.",
        allowed_metadata_keys=frozenset(
            {
                "input_source",
                "status",
                "latency_bucket",
                "latency_ms",
                "correction_succeeded",
                "tts_succeeded",
                "error_type",
            }
        ),
        required_for_release=True,
    ),
    "onboarding.completed": EventDefinition(
        name="onboarding.completed",
        owner="product",
        description="A user completed first-run onboarding.",
        allowed_metadata_keys=frozenset({"ui_lang", "level", "pronouns"}),
        required_for_release=True,
    ),
    "voice.transcribed": EventDefinition(
        name="voice.transcribed",
        owner="operations",
        description="A voice note was transcribed.",
        allowed_metadata_keys=frozenset({"latency_ms", "provider", "model", "audio_size"}),
    ),
    "correction.completed": EventDefinition(
        name="correction.completed",
        owner="product",
        description="A correction pass completed.",
        allowed_metadata_keys=frozenset({"model", "latency_ms", "mistake_count", "status"}),
    ),
    "settings.changed": EventDefinition(
        name="settings.changed",
        owner="product",
        description="A user setting changed.",
        allowed_metadata_keys=frozenset({"setting_key", "old_value", "new_value", "source"}),
    ),
    "feature.evaluated": EventDefinition(
        name="feature.evaluated",
        owner="product",
        description="A feature decision was evaluated for a user.",
        allowed_metadata_keys=frozenset({"enabled", "reason", "bucket"}),
    ),
    "feature.exposed": EventDefinition(
        name="feature.exposed",
        owner="product",
        description="A user actually saw or used feature-flagged behavior.",
        allowed_metadata_keys=frozenset({"enabled", "assignment_id", "surface"}),
        required_for_release=True,
    ),
    "experiment.assigned": EventDefinition(
        name="experiment.assigned",
        owner="product",
        description="A user was assigned to an experiment variant.",
        allowed_metadata_keys=frozenset({"assignment_id", "bucket", "reason"}),
    ),
    "admin.config.updated": EventDefinition(
        name="admin.config.updated",
        owner="operations",
        description="An admin changed runtime configuration.",
        allowed_metadata_keys=frozenset({"key", "source"}),
        required_for_release=True,
    ),
    "admin.flag.updated": EventDefinition(
        name="admin.flag.updated",
        owner="product",
        description="An admin changed a feature flag.",
        allowed_metadata_keys=frozenset({"feature_key", "action"}),
    ),
    "admin.experiment.updated": EventDefinition(
        name="admin.experiment.updated",
        owner="product",
        description="An admin changed an experiment.",
        allowed_metadata_keys=frozenset({"experiment_key", "action"}),
    ),
    "provider.call": EventDefinition(
        name="provider.call",
        owner="operations",
        description="A provider call completed.",
        allowed_metadata_keys=frozenset(
            {"step", "provider", "model", "latency_ms", "status"}
        ),
    ),
    "provider.failed": EventDefinition(
        name="provider.failed",
        owner="operations",
        description="A provider call failed.",
        allowed_metadata_keys=frozenset(
            {"step", "provider", "error_type", "integration_error_id"}
        ),
    ),
    "provider.fallback": EventDefinition(
        name="provider.fallback",
        owner="operations",
        description="The primary provider failed and a fallback provider completed the request.",
        allowed_metadata_keys=frozenset(
            {"step", "primary_provider", "fallback_provider", "attempts"}
        ),
    ),
    "integration.error": EventDefinition(
        name="integration.error",
        owner="operations",
        description="An integration error was recorded.",
        allowed_metadata_keys=frozenset({"step", "provider", "error_type"}),
    ),
}


def get_event_definition(event_name: str) -> EventDefinition:
    try:
        return EVENT_CATALOG[event_name]
    except KeyError as exc:
        raise ValueError(f"Unknown analytics event: {event_name}") from exc


def validate_event_metadata(event_name: str, metadata: dict[str, Any]) -> dict[str, Any]:
    definition = get_event_definition(event_name)
    disallowed = set(metadata) - definition.allowed_metadata_keys
    sensitive = set(metadata) & SENSITIVE_METADATA_KEYS
    if sensitive:
        keys = ", ".join(sorted(sensitive))
        raise ValueError(f"Sensitive analytics metadata is not allowed: {keys}")
    if disallowed:
        keys = ", ".join(sorted(disallowed))
        raise ValueError(f"Metadata keys are not allowed for {event_name}: {keys}")
    return metadata


class AnalyticsEventTracker:
    def __init__(self, store: Store) -> None:
        self._store = store

    def track(
        self,
        *,
        event_name: str,
        source_service: str,
        user_id: int | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        feature_key: str | None = None,
        experiment_key: str | None = None,
        variant_key: str | None = None,
        assignment_id: int | None = None,
        integration_error_id: int | None = None,
        metadata: dict[str, Any] | None = None,
        occurred_at: datetime | None = None,
    ) -> int:
        safe_metadata = validate_event_metadata(event_name, metadata or {})
        return self._store.insert_analytics_event(
            event_name=event_name,
            occurred_at=occurred_at or datetime.now(timezone.utc),
            source_service=source_service,
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            feature_key=feature_key,
            experiment_key=experiment_key,
            variant_key=variant_key,
            assignment_id=assignment_id,
            integration_error_id=integration_error_id,
            metadata=safe_metadata,
        )
