from __future__ import annotations

import logging
from datetime import date, datetime, timedelta, timezone
from typing import Any

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import ConnectionPool

from chatty_rest.constants import (
    DEFAULT_EXPLANATION_LANG,
    DEFAULT_LEVEL,
    DEFAULT_REPLY_MODE,
    DEFAULT_TOPIC,
    DEFAULT_UI_LANG,
    DEFAULT_VOICE_SPEED,
    default_correction_mode_for_level,
)
from chatty_rest.models import HistoryMessage, UsageEventType, UserRecord, UserSettings

_CONFIG_DEFAULTS: dict[str, str] = {
    "bot_private": "false",
    "maintenance_message": "The bot is down for maintenance at the moment. Please try again later.",
    "rate_limit_short_count": "50",
    "rate_limit_short_hours": "12",
    "rate_limit_long_count": "250",
    "rate_limit_long_days": "7",
}

logger = logging.getLogger(__name__)


class Store:
    def __init__(
        self,
        database_url: str,
        history_limit: int = 20,
        admin_telegram_ids: frozenset[int] | None = None,
        *,
        pool_min_size: int = 2,
        pool_max_size: int = 10,
    ) -> None:
        self._database_url = database_url
        self._history_limit = history_limit
        self._admin_telegram_ids = admin_telegram_ids or frozenset()
        self._pool = ConnectionPool(
            database_url,
            min_size=pool_min_size,
            max_size=pool_max_size,
            kwargs={"row_factory": dict_row},
            open=True,
        )
        self.seed_config_defaults()
        self.backfill_users()

    def _effective_history_limit(self) -> int:
        return self._history_limit

    def set_history_limit(self, limit: int) -> None:
        self._history_limit = limit

    def _connect(self):
        return self._pool.connection()

    def close(self) -> None:
        self._pool.close()

    def _row_to_settings(self, user_id: int, row: dict) -> UserSettings:
        return UserSettings(
            user_id=user_id,
            level=row["level"],
            topic=row["topic"],
            corrections=row["corrections"],
            corrections_explicit=bool(row["corrections_explicit"]),
            reply_mode=row["reply_mode"],
            voice_speed=row["voice_speed"],
            ui_lang=row["ui_lang"],
            explanation_lang=row["explanation_lang"],
            explanations_in_your_language=bool(
                row.get("explanations_in_your_language", True)
            ),
            pronouns=row.get("pronouns"),
            session_topic_text=row.get("session_topic_text"),
            pending_action=row.get("pending_action"),
            awaiting_topic_change_opener=bool(
                row.get("awaiting_topic_change_opener", False)
            ),
        )

    def get_or_create_settings(self, user_id: int) -> UserSettings:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM user_settings WHERE user_id = %s",
                (user_id,),
            ).fetchone()
            if row is None:
                settings = UserSettings(
                    user_id=user_id,
                    level=DEFAULT_LEVEL,
                    topic=DEFAULT_TOPIC,
                    corrections=default_correction_mode_for_level(DEFAULT_LEVEL),
                    corrections_explicit=False,
                    reply_mode=DEFAULT_REPLY_MODE,
                    voice_speed=DEFAULT_VOICE_SPEED,
                    ui_lang=DEFAULT_UI_LANG,
                    explanation_lang=DEFAULT_EXPLANATION_LANG,
                )
                self._insert_settings(conn, settings)
                return settings
            return self._row_to_settings(user_id, row)

    def save_settings(self, settings: UserSettings) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO user_settings
                (user_id, level, topic, corrections, corrections_explicit, reply_mode, voice_speed, ui_lang, explanation_lang, explanations_in_your_language, pronouns, session_topic_text, pending_action, awaiting_topic_change_opener)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT(user_id) DO UPDATE SET
                    level = EXCLUDED.level,
                    topic = EXCLUDED.topic,
                    corrections = EXCLUDED.corrections,
                    corrections_explicit = EXCLUDED.corrections_explicit,
                    reply_mode = EXCLUDED.reply_mode,
                    voice_speed = EXCLUDED.voice_speed,
                    ui_lang = EXCLUDED.ui_lang,
                    explanation_lang = EXCLUDED.explanation_lang,
                    explanations_in_your_language = EXCLUDED.explanations_in_your_language,
                    pronouns = EXCLUDED.pronouns,
                    session_topic_text = EXCLUDED.session_topic_text,
                    pending_action = EXCLUDED.pending_action,
                    awaiting_topic_change_opener = EXCLUDED.awaiting_topic_change_opener
                """,
                (
                    settings.user_id,
                    settings.level,
                    settings.topic,
                    settings.corrections,
                    settings.corrections_explicit,
                    settings.reply_mode,
                    settings.voice_speed,
                    settings.ui_lang,
                    settings.explanation_lang,
                    settings.explanations_in_your_language,
                    settings.pronouns,
                    settings.session_topic_text,
                    settings.pending_action,
                    settings.awaiting_topic_change_opener,
                ),
            )

    def _insert_settings(
        self,
        conn: psycopg.Connection,
        settings: UserSettings,
    ) -> None:
        conn.execute(
            """
            INSERT INTO user_settings
            (user_id, level, topic, corrections, corrections_explicit, reply_mode, voice_speed, ui_lang, explanation_lang, explanations_in_your_language, pronouns, session_topic_text, pending_action, awaiting_topic_change_opener)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            """,
            (
                settings.user_id,
                settings.level,
                settings.topic,
                settings.corrections,
                settings.corrections_explicit,
                settings.reply_mode,
                settings.voice_speed,
                settings.ui_lang,
                settings.explanation_lang,
                settings.explanations_in_your_language,
                settings.pronouns,
                settings.session_topic_text,
                settings.pending_action,
                settings.awaiting_topic_change_opener,
            ),
        )

    def get_history(self, user_id: int) -> list[HistoryMessage]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT user_content, ai_reply_text, created_at FROM chat_turns
                WHERE user_id = %s
                ORDER BY id DESC
                LIMIT %s
                """,
                (user_id, self._effective_history_limit()),
            ).fetchall()
        messages = []
        for row in reversed(rows):
            messages.append(
                HistoryMessage(
                    role="user",
                    content=row["user_content"],
                    created_at=row["created_at"],
                )
            )
            messages.append(
                HistoryMessage(
                    role="assistant",
                    content=row["ai_reply_text"],
                    created_at=row["created_at"],
                )
            )
        return messages

    def append_history(self, user_id: int, role: str, content: str) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO conversation_history (user_id, role, content, created_at)
                VALUES (%s, %s, %s, %s)
                """,
                (user_id, role, content, now),
            )
            excess = conn.execute(
                """
                SELECT id FROM conversation_history
                WHERE user_id = %s
                ORDER BY id DESC
                OFFSET %s
                """,
                (user_id, self._effective_history_limit()),
            ).fetchall()
            if excess:
                ids = [row["id"] for row in excess]
                conn.execute(
                    "DELETE FROM conversation_history WHERE id = ANY(%s)",
                    (ids,),
                )

    def clear_history(self, user_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "DELETE FROM conversation_history WHERE user_id = %s",
                (user_id,),
            )

    def put_voice_transcription(
        self,
        chat_id: int,
        message_id: int,
        text: str,
        ttl_seconds: int = 86400,
    ) -> None:
        expires_at = datetime.now(timezone.utc) + timedelta(seconds=ttl_seconds)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO voice_reply_transcriptions (chat_id, message_id, text, expires_at)
                VALUES (%s, %s, %s, %s)
                ON CONFLICT(chat_id, message_id) DO UPDATE SET
                    text = EXCLUDED.text,
                    expires_at = EXCLUDED.expires_at
                """,
                (chat_id, message_id, text, expires_at),
            )

    def get_voice_transcription(self, chat_id: int, message_id: int) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT text, expires_at FROM voice_reply_transcriptions
                WHERE chat_id = %s AND message_id = %s
                """,
                (chat_id, message_id),
            ).fetchone()
            if row is None:
                return None
            expires_at = row["expires_at"]
            if datetime.now(timezone.utc) > expires_at:
                conn.execute(
                    """
                    DELETE FROM voice_reply_transcriptions
                    WHERE chat_id = %s AND message_id = %s
                    """,
                    (chat_id, message_id),
                )
                return None
            return row["text"]

    def log_llm(
        self,
        *,
        user_id: int | None,
        pass_type: str | None,
        model: str,
        latency_ms: int,
        input_preview: str,
        output_preview: str,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO llm_logs
                (user_id, pass_type, model, latency_ms, input_preview, output_preview,
                 request_id, practice_turn_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    pass_type,
                    model,
                    latency_ms,
                    input_preview,
                    output_preview,
                    request_id,
                    practice_turn_id,
                    datetime.now(timezone.utc),
                ),
            )
        self._track_provider_call(
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            step=pass_type or "llm",
            provider="llm",
            model=model,
            latency_ms=latency_ms,
            status="ok",
        )

    def log_stt(
        self,
        *,
        user_id: int | None,
        model: str,
        audio_size: int,
        latency_ms: int,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO stt_logs
                    (user_id, model, audio_size, latency_ms, request_id,
                     practice_turn_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    model,
                    audio_size,
                    latency_ms,
                    request_id,
                    practice_turn_id,
                    datetime.now(timezone.utc),
                ),
            )
        self._track_provider_call(
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            step="stt",
            provider="stt",
            model=model,
            latency_ms=latency_ms,
            status="ok",
        )

    def log_tts(
        self,
        *,
        user_id: int | None,
        model: str,
        text_length: int,
        latency_ms: int,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO tts_logs
                    (user_id, model, text_length, latency_ms, request_id,
                     practice_turn_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    model,
                    text_length,
                    latency_ms,
                    request_id,
                    practice_turn_id,
                    datetime.now(timezone.utc),
                ),
            )
        self._track_provider_call(
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            step="tts",
            provider="tts",
            model=model,
            latency_ms=latency_ms,
            status="ok",
        )

    def _track_provider_call(
        self,
        *,
        user_id: int | None,
        step: str,
        provider: str,
        model: str,
        latency_ms: int,
        status: str,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        try:
            self.insert_analytics_event(
                event_name="provider.call",
                occurred_at=datetime.now(timezone.utc),
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                metadata={
                    "step": step,
                    "provider": provider,
                    "model": model,
                    "latency_ms": latency_ms,
                    "status": status,
                },
            )
        except Exception:  # noqa: BLE001
            logger.exception("Provider analytics event tracking failed")

    def log_integration_error(
        self,
        *,
        user_id: int | None,
        step: str,
        provider: str | None,
        error_type: str,
        error_message: str,
        traceback_text: str | None = None,
        details: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO integration_errors
                (user_id, step, provider, error_type, error_message, traceback,
                 details, request_id, practice_turn_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    user_id,
                    step,
                    provider,
                    error_type,
                    error_message,
                    traceback_text,
                    details,
                    request_id,
                    practice_turn_id,
                    datetime.now(timezone.utc),
                ),
            ).fetchone()
        integration_error_id = int(row["id"])
        try:
            self.insert_analytics_event(
                event_name="integration.error",
                occurred_at=datetime.now(timezone.utc),
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                integration_error_id=integration_error_id,
                metadata={
                    "step": step,
                    "provider": provider,
                    "error_type": error_type,
                },
            )
            self.insert_analytics_event(
                event_name="provider.failed",
                occurred_at=datetime.now(timezone.utc),
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                integration_error_id=integration_error_id,
                metadata={
                    "step": step,
                    "provider": provider,
                    "error_type": error_type,
                    "integration_error_id": integration_error_id,
                },
            )
        except Exception:  # noqa: BLE001
            logger.exception("Integration error analytics event tracking failed")

    def insert_analytics_event(
        self,
        *,
        event_name: str,
        occurred_at: datetime,
        source_service: str,
        user_id: int | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        feature_key: str | None = None,
        experiment_key: str | None = None,
        variant_key: str | None = None,
        assignment_id: int | None = None,
        integration_error_id: int | None = None,
        metadata: dict | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO analytics_events
                    (event_name, occurred_at, source_service, user_id, request_id,
                     practice_turn_id, feature_key, experiment_key, variant_key,
                     assignment_id, integration_error_id, metadata)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    event_name,
                    occurred_at,
                    source_service,
                    user_id,
                    request_id,
                    practice_turn_id,
                    feature_key,
                    experiment_key,
                    variant_key,
                    assignment_id,
                    integration_error_id,
                    Jsonb(metadata or {}),
                ),
            ).fetchone()
        return int(row["id"])

    def list_analytics_events(
        self,
        *,
        days: int = 7,
        event_name: str | None = None,
        user_id: int | None = None,
        feature_key: str | None = None,
        experiment_key: str | None = None,
        variant_key: str | None = None,
        source_service: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        filters = ["occurred_at >= %s"]
        params: list = [since]
        for column, value in (
            ("event_name", event_name),
            ("user_id", user_id),
            ("feature_key", feature_key),
            ("experiment_key", experiment_key),
            ("variant_key", variant_key),
            ("source_service", source_service),
        ):
            if value is not None and value != "":
                filters.append(f"{column} = %s")
                params.append(value)
        where = " AND ".join(filters)
        with self._connect() as conn:
            total = conn.execute(
                f"SELECT COUNT(*) AS count FROM analytics_events WHERE {where}",
                tuple(params),
            ).fetchone()["count"]
            rows = conn.execute(
                f"""
                SELECT id, event_name, occurred_at, source_service, user_id, request_id,
                       practice_turn_id, feature_key, experiment_key, variant_key,
                       assignment_id, integration_error_id, metadata, created_at
                FROM analytics_events
                WHERE {where}
                ORDER BY occurred_at DESC, id DESC
                LIMIT %s OFFSET %s
                """,
                (*params, limit, offset),
            ).fetchall()
        return [dict(row) for row in rows], int(total)

    def upsert_feature_flag(
        self,
        *,
        key: str,
        name: str,
        description: str = "",
        enabled: bool = False,
        rollout_percentage: float = 0.0,
        targeting_rules: dict | None = None,
        default_variant_key: str | None = None,
        owner: str = "product",
        assignment_salt: str = "default",
    ) -> dict:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO feature_flags
                    (key, name, description, enabled, rollout_percentage,
                     targeting_rules, default_variant_key, owner, assignment_salt,
                     updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    enabled = EXCLUDED.enabled,
                    rollout_percentage = EXCLUDED.rollout_percentage,
                    targeting_rules = EXCLUDED.targeting_rules,
                    default_variant_key = EXCLUDED.default_variant_key,
                    owner = EXCLUDED.owner,
                    assignment_salt = EXCLUDED.assignment_salt,
                    updated_at = EXCLUDED.updated_at
                RETURNING *
                """,
                (
                    key,
                    name,
                    description,
                    enabled,
                    rollout_percentage,
                    Jsonb(targeting_rules or {}),
                    default_variant_key,
                    owner,
                    assignment_salt,
                    now,
                ),
            ).fetchone()
        return dict(row)

    def insert_feature_flag_if_missing(
        self,
        *,
        key: str,
        name: str,
        description: str = "",
        enabled: bool = False,
        rollout_percentage: float = 0.0,
        targeting_rules: dict | None = None,
        default_variant_key: str | None = None,
        owner: str = "product",
        assignment_salt: str = "default",
    ) -> dict:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO feature_flags
                    (key, name, description, enabled, rollout_percentage,
                     targeting_rules, default_variant_key, owner, assignment_salt,
                     updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET archived_at = NULL
                RETURNING *
                """,
                (
                    key,
                    name,
                    description,
                    enabled,
                    rollout_percentage,
                    Jsonb(targeting_rules or {}),
                    default_variant_key,
                    owner,
                    assignment_salt,
                    now,
                ),
            ).fetchone()
        return dict(row)

    def list_feature_flags(self, *, include_archived: bool = False) -> list[dict]:
        where = "" if include_archived else "WHERE archived_at IS NULL"
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT * FROM feature_flags
                {where}
                ORDER BY key ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def archive_feature_flag(self, feature_key: str) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE feature_flags
                SET archived_at = NOW(), updated_at = NOW()
                WHERE key = %s
                """,
                (feature_key,),
            )

    def get_feature_override(self, feature_key: str, user_id: int) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM feature_flag_overrides
                WHERE feature_key = %s AND user_id = %s
                """,
                (feature_key, user_id),
            ).fetchone()
        return dict(row) if row is not None else None

    def list_feature_overrides(self, feature_key: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM feature_flag_overrides
                WHERE feature_key = %s
                ORDER BY updated_at DESC, user_id ASC
                """,
                (feature_key,),
            ).fetchall()
        return [dict(row) for row in rows]

    def upsert_feature_override(
        self,
        *,
        feature_key: str,
        user_id: int,
        enabled: bool,
        variant_key: str | None = None,
        reason: str = "",
        created_by: str | None = None,
    ) -> dict:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO feature_flag_overrides
                    (feature_key, user_id, enabled, variant_key, reason, created_by, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (feature_key, user_id) DO UPDATE SET
                    enabled = EXCLUDED.enabled,
                    variant_key = EXCLUDED.variant_key,
                    reason = EXCLUDED.reason,
                    created_by = EXCLUDED.created_by,
                    updated_at = EXCLUDED.updated_at
                RETURNING *
                """,
                (feature_key, user_id, enabled, variant_key, reason, created_by, now),
            ).fetchone()
        return dict(row)

    def get_feature_assignment(self, feature_key: str, user_id: int) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM feature_assignments
                WHERE feature_key = %s AND user_id = %s
                """,
                (feature_key, user_id),
            ).fetchone()
        return dict(row) if row is not None else None

    def upsert_feature_assignment(
        self,
        *,
        feature_key: str,
        user_id: int,
        enabled: bool,
        variant_key: str | None,
        assignment_reason: str,
        bucket: int | None,
        tracking_context: dict,
    ) -> int:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO feature_assignments
                    (feature_key, user_id, enabled, variant_key, assignment_reason,
                     bucket, tracking_context, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (feature_key, user_id) DO UPDATE SET
                    enabled = EXCLUDED.enabled,
                    variant_key = EXCLUDED.variant_key,
                    assignment_reason = EXCLUDED.assignment_reason,
                    bucket = EXCLUDED.bucket,
                    tracking_context = EXCLUDED.tracking_context,
                    updated_at = EXCLUDED.updated_at
                RETURNING id
                """,
                (
                    feature_key,
                    user_id,
                    enabled,
                    variant_key,
                    assignment_reason,
                    bucket,
                    Jsonb(tracking_context),
                    now,
                ),
            ).fetchone()
        return int(row["id"])

    def insert_feature_exposure(
        self,
        *,
        feature_key: str,
        user_id: int,
        assignment_id: int | None,
        enabled: bool,
        experiment_key: str | None,
        variant_key: str | None,
        request_id: str | None = None,
        metadata: dict | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO feature_exposures
                    (feature_key, user_id, assignment_id, enabled, experiment_key,
                     variant_key, request_id, metadata)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    feature_key,
                    user_id,
                    assignment_id,
                    enabled,
                    experiment_key,
                    variant_key,
                    request_id,
                    Jsonb(metadata or {}),
                ),
            ).fetchone()
        return int(row["id"])

    def upsert_experiment(
        self,
        *,
        key: str,
        feature_key: str,
        name: str,
        primary_metric_key: str,
        description: str = "",
        status: str = "draft",
        eligibility_rules: dict | None = None,
        primary_event_name: str | None = None,
        guardrail_metrics: list | None = None,
        owner: str = "product",
        assignment_salt: str = "default",
    ) -> dict:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO experiments
                    (key, feature_key, name, description, status, eligibility_rules,
                     primary_metric_key, primary_event_name, guardrail_metrics,
                     owner, assignment_salt, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (key) DO UPDATE SET
                    feature_key = EXCLUDED.feature_key,
                    name = EXCLUDED.name,
                    description = EXCLUDED.description,
                    status = EXCLUDED.status,
                    eligibility_rules = EXCLUDED.eligibility_rules,
                    primary_metric_key = EXCLUDED.primary_metric_key,
                    primary_event_name = EXCLUDED.primary_event_name,
                    guardrail_metrics = EXCLUDED.guardrail_metrics,
                    owner = EXCLUDED.owner,
                    assignment_salt = EXCLUDED.assignment_salt,
                    updated_at = EXCLUDED.updated_at
                RETURNING *
                """,
                (
                    key,
                    feature_key,
                    name,
                    description,
                    status,
                    Jsonb(eligibility_rules or {}),
                    primary_metric_key,
                    primary_event_name,
                    Jsonb(guardrail_metrics or []),
                    owner,
                    assignment_salt,
                    now,
                ),
            ).fetchone()
        return dict(row)

    def list_experiments(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT *
                FROM experiments
                ORDER BY created_at DESC, key ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def upsert_experiment_variant(
        self,
        *,
        experiment_key: str,
        variant_key: str,
        name: str,
        weight: float,
        config: dict | None = None,
    ) -> dict:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO experiment_variants
                    (experiment_key, variant_key, name, weight, config, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (experiment_key, variant_key) DO UPDATE SET
                    name = EXCLUDED.name,
                    weight = EXCLUDED.weight,
                    config = EXCLUDED.config,
                    updated_at = EXCLUDED.updated_at
                RETURNING *
                """,
                (experiment_key, variant_key, name, weight, Jsonb(config or {}), now),
            ).fetchone()
        return dict(row)

    def get_running_experiment_for_feature(self, feature_key: str) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM experiments
                WHERE feature_key = %s AND status = 'running'
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (feature_key,),
            ).fetchone()
        return dict(row) if row is not None else None

    def list_experiment_variants(self, experiment_key: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM experiment_variants
                WHERE experiment_key = %s
                ORDER BY id ASC
                """,
                (experiment_key,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_experiment_assignment(
        self, experiment_key: str, user_id: int
    ) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM experiment_assignments
                WHERE experiment_key = %s AND user_id = %s
                """,
                (experiment_key, user_id),
            ).fetchone()
        return dict(row) if row is not None else None

    def upsert_experiment_assignment(
        self,
        *,
        experiment_key: str,
        user_id: int,
        variant_key: str,
        assignment_reason: str,
        bucket: int | None,
        feature_assignment_id: int | None,
    ) -> int:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO experiment_assignments
                    (experiment_key, user_id, variant_key, assignment_reason,
                     bucket, feature_assignment_id, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (experiment_key, user_id) DO UPDATE SET
                    variant_key = EXCLUDED.variant_key,
                    assignment_reason = EXCLUDED.assignment_reason,
                    bucket = EXCLUDED.bucket,
                    feature_assignment_id = EXCLUDED.feature_assignment_id,
                    updated_at = EXCLUDED.updated_at
                RETURNING id
                """,
                (
                    experiment_key,
                    user_id,
                    variant_key,
                    assignment_reason,
                    bucket,
                    feature_assignment_id,
                    now,
                ),
            ).fetchone()
        return int(row["id"])

    def insert_experiment_exposure(
        self,
        *,
        experiment_key: str,
        user_id: int,
        variant_key: str,
        assignment_id: int | None,
        feature_exposure_id: int | None,
        request_id: str | None = None,
        metadata: dict | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO experiment_exposures
                    (experiment_key, user_id, variant_key, assignment_id,
                     feature_exposure_id, request_id, metadata)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    experiment_key,
                    user_id,
                    variant_key,
                    assignment_id,
                    feature_exposure_id,
                    request_id,
                    Jsonb(metadata or {}),
                ),
            ).fetchone()
        return int(row["id"])

    def experiment_report(self, experiment_key: str, *, days: int = 30) -> list[dict]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        with self._connect() as conn:
            rows = conn.execute(
                """
                WITH exposure_counts AS (
                    SELECT variant_key,
                           COUNT(*) AS exposures,
                           COUNT(DISTINCT user_id) AS exposed_users
                    FROM experiment_exposures
                    WHERE experiment_key = %s AND exposed_at >= %s
                    GROUP BY variant_key
                ),
                conversion_counts AS (
                    SELECT variant_key,
                           COUNT(*) AS conversions,
                           COUNT(DISTINCT user_id) AS converted_users
                    FROM analytics_events
                    WHERE experiment_key = %s
                      AND occurred_at >= %s
                      AND event_name = (
                          SELECT COALESCE(primary_event_name, primary_metric_key)
                          FROM experiments
                          WHERE key = %s
                      )
                    GROUP BY variant_key
                ),
                guardrail_errors AS (
                    SELECT variant_key,
                           COUNT(*) AS error_events
                    FROM analytics_events
                    WHERE experiment_key = %s
                      AND occurred_at >= %s
                      AND event_name IN ('provider.failed', 'integration.error')
                    GROUP BY variant_key
                ),
                guardrail_latency AS (
                    SELECT variant_key,
                           AVG((metadata->>'latency_ms')::numeric) AS avg_latency_ms
                    FROM analytics_events
                    WHERE experiment_key = %s
                      AND occurred_at >= %s
                      AND event_name = 'provider.call'
                      AND metadata ? 'latency_ms'
                    GROUP BY variant_key
                )
                SELECT v.variant_key,
                       COALESCE(e.exposures, 0) AS exposures,
                       COALESCE(e.exposed_users, 0) AS exposed_users,
                       COALESCE(c.conversions, 0) AS conversions,
                       COALESCE(c.converted_users, 0) AS converted_users,
                       COALESCE(g.error_events, 0) AS error_events,
                       COALESCE(l.avg_latency_ms, 0) AS avg_latency_ms
                FROM experiment_variants v
                LEFT JOIN exposure_counts e ON e.variant_key = v.variant_key
                LEFT JOIN conversion_counts c ON c.variant_key = v.variant_key
                LEFT JOIN guardrail_errors g ON g.variant_key = v.variant_key
                LEFT JOIN guardrail_latency l ON l.variant_key = v.variant_key
                WHERE v.experiment_key = %s
                ORDER BY v.id ASC
                """,
                (
                    experiment_key,
                    since,
                    experiment_key,
                    since,
                    experiment_key,
                    experiment_key,
                    since,
                    experiment_key,
                    since,
                    experiment_key,
                ),
            ).fetchall()
        result = []
        for row in rows:
            exposed = int(row["exposed_users"])
            converted = int(row["converted_users"])
            result.append(
                {
                    "variant_key": row["variant_key"],
                    "exposures": int(row["exposures"]),
                    "exposed_users": exposed,
                    "conversions": int(row["conversions"]),
                    "converted_users": converted,
                    "conversion_rate": round(converted / exposed, 4)
                    if exposed
                    else 0,
                    "error_events": int(row["error_events"]),
                    "avg_latency_ms": float(row["avg_latency_ms"]),
                }
            )
        return result

    def integration_error_stats(self, *, days: int = 7) -> list[dict]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT step, provider, error_type, COUNT(*) AS count
                FROM integration_errors
                WHERE created_at >= %s AND error_type <> 'FallbackUsed'
                GROUP BY step, provider, error_type
                ORDER BY count DESC, step ASC, provider ASC
                """,
                (since,),
            ).fetchall()
            return [dict(row) for row in rows]

    def integration_error_step_totals(self, *, days: int = 7) -> list[dict]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT step, COUNT(*) AS count
                FROM integration_errors
                WHERE created_at >= %s AND error_type <> 'FallbackUsed'
                GROUP BY step
                ORDER BY count DESC, step ASC
                """,
                (since,),
            ).fetchall()
            return [dict(row) for row in rows]

    def integration_fallback_warnings(self, *, days: int = 7) -> list[dict]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT user_id, step, provider, error_type, error_message, details,
                       created_at
                FROM integration_errors
                WHERE created_at >= %s AND error_type = 'FallbackUsed'
                ORDER BY created_at DESC
                LIMIT 25
                """,
                (since,),
            ).fetchall()
        return [dict(row) for row in rows]

    def list_integration_errors(
        self,
        *,
        days: int = 7,
        step: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        params: list = [since]
        filters = ["created_at >= %s", "error_type <> 'FallbackUsed'"]
        if step:
            filters.append("step = %s")
            params.append(step)
        where = " AND ".join(filters)
        with self._connect() as conn:
            total = conn.execute(
                f"""
                SELECT COUNT(*) AS count FROM integration_errors
                WHERE {where}
                """,
                tuple(params),
            ).fetchone()["count"]
            params.extend([limit, offset])
            rows = conn.execute(
                f"""
                SELECT id, user_id, step, provider, error_type, error_message,
                       traceback, details, created_at
                FROM integration_errors
                WHERE {where}
                ORDER BY created_at DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params),
            ).fetchall()
            return [dict(row) for row in rows], int(total)

    def _row_to_user(self, row: dict) -> UserRecord:
        return UserRecord(
            id=row["id"],
            username=row["username"],
            first_name=row["first_name"],
            first_seen_at=row["first_seen_at"],
            last_seen_at=row["last_seen_at"],
            last_message_at=row["last_message_at"],
            ban_status=row["ban_status"],
            ban_until=row["ban_until"],
            is_admin=bool(row["is_admin"]),
        )

    def upsert_user(
        self,
        user_id: int,
        *,
        username: str | None = None,
        first_name: str | None = None,
    ) -> UserRecord:
        now = datetime.now(timezone.utc)
        is_admin = user_id in self._admin_telegram_ids
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE id = %s",
                (user_id,),
            ).fetchone()
            if row is None:
                conn.execute(
                    """
                    INSERT INTO users
                    (id, username, first_name, first_seen_at, last_seen_at, is_admin)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (user_id, username, first_name, now, now, is_admin),
                )
                conn.execute("SELECT setval('users_id_seq', COALESCE((SELECT MAX(id) FROM users), 1))")
            else:
                conn.execute(
                    """
                    UPDATE users SET
                        username = %s,
                        first_name = %s,
                        last_seen_at = %s,
                        is_admin = %s OR is_admin
                    WHERE id = %s
                    """,
                    (username, first_name, now, is_admin, user_id),
                )
            row = conn.execute(
                "SELECT * FROM users WHERE id = %s",
                (user_id,),
            ).fetchone()
        return self._row_to_user(row)

    def get_active_telegram_user_ids(self, days: int = 3) -> list[int]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT DISTINCT ui.provider_id
                FROM user_identities ui
                JOIN chat_turns ct ON ui.user_id = ct.user_id
                WHERE ui.provider = 'telegram'
                  AND ct.created_at >= NOW() - %s
                """,
                (timedelta(days=days),)
            ).fetchall()
        return [int(row["provider_id"]) for row in rows if row["provider_id"].isdigit()]

    def get_user(self, user_id: int) -> UserRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE id = %s",
                (user_id,),
            ).fetchone()
        if row is None:
            return None
        return self._row_to_user(row)

    def count_user_messages(self, user_id: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT COUNT(*) AS c FROM usage_events WHERE user_id = %s",
                (user_id,),
            ).fetchone()
        return int(row["c"])

    def list_users(
        self,
        *,
        search: str = "",
        sort: str = "last_message_at",
        order: str = "desc",
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        allowed_sort = {
            "last_message_at",
            "last_seen_at",
            "first_seen_at",
            "id",
            "msgs_7d",
            "msgs_total",
        }
        if sort not in allowed_sort:
            sort = "last_message_at"
        order_sql = "DESC" if order.lower() == "desc" else "ASC"
        params: list = []
        where = ""
        if search.strip():
            where = (
                "WHERE CAST(u.id AS TEXT) LIKE %s "
                "OR u.username ILIKE %s OR u.first_name ILIKE %s"
            )
            pattern = f"%{search.strip()}%"
            params.extend([pattern, pattern, pattern])

        count_sql = f"SELECT COUNT(*) AS c FROM users u {where}"
        list_sql = f"""
            SELECT u.*,
                COALESCE(m7.cnt, 0) AS msgs_7d,
                COALESCE(mt.cnt, 0) AS msgs_total,
                s.level, s.topic, s.reply_mode
            FROM users u
            LEFT JOIN user_settings s ON s.user_id = u.id
            LEFT JOIN LATERAL (
                SELECT COUNT(*) AS cnt FROM usage_events e
                WHERE e.user_id = u.id
                  AND e.occurred_at > NOW() - INTERVAL '7 days'
            ) m7 ON TRUE
            LEFT JOIN LATERAL (
                SELECT COUNT(*) AS cnt FROM usage_events e
                WHERE e.user_id = u.id
            ) mt ON TRUE
            {where}
            ORDER BY {sort} {order_sql} NULLS LAST
            LIMIT %s OFFSET %s
        """
        with self._connect() as conn:
            total = conn.execute(count_sql, params).fetchone()["c"]
            rows = conn.execute(list_sql, [*params, limit, offset]).fetchall()
        return rows, total

    def set_ban(
        self,
        user_id: int,
        *,
        ban_status: str,
        ban_until: datetime | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE users SET ban_status = %s, ban_until = %s
                WHERE id = %s
                """,
                (ban_status, ban_until, user_id),
            )

    def clear_ban(self, user_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE users SET ban_status = 'none', ban_until = NULL
                WHERE id = %s
                """,
                (user_id,),
            )

    def insert_usage_event(
        self,
        user_id: int,
        event_type: UsageEventType,
        *,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO usage_events
                    (user_id, event_type, occurred_at, request_id, practice_turn_id)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    user_id,
                    event_type,
                    datetime.now(timezone.utc),
                    request_id,
                    practice_turn_id,
                ),
            ).fetchone()
        return int(row["id"])

    def touch_last_message(self, user_id: int) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                "UPDATE users SET last_message_at = %s WHERE id = %s",
                (now, user_id),
            )

    def admit_practice_turn(
        self,
        *,
        user: UserRecord,
        event_type: UsageEventType,
        input_source: str,
        request_id: str,
        idempotency_key: str,
        bot_private: bool,
        is_admin: bool,
        short_limit: int,
        short_window: timedelta,
        long_limit: int,
        long_window: timedelta,
    ) -> dict[str, Any]:
        now = datetime.now(timezone.utc)
        short_since = now - short_window
        long_since = now - long_window
        with self._connect() as conn:
            with conn.transaction():
                conn.execute("SELECT pg_advisory_xact_lock(%s)", (user.id,))
                existing = conn.execute(
                    """
                    SELECT * FROM practice_turns
                    WHERE user_id = %s AND idempotency_key = %s
                    FOR UPDATE
                    """,
                    (user.id, idempotency_key),
                ).fetchone()
                if existing is not None:
                    result = dict(existing)
                    result["allowed"] = result["status"] == "admitted"
                    result["idempotent_replay"] = True
                    result["usage_recorded"] = False
                    result["reason"] = result.get("denial_reason") or "ok"
                    return result

                denied = self._practice_turn_denial(
                    conn,
                    user=user,
                    bot_private=bot_private,
                    is_admin=is_admin,
                    short_limit=short_limit,
                    short_since=short_since,
                    short_window=short_window,
                    long_limit=long_limit,
                    long_since=long_since,
                    long_window=long_window,
                )
                if denied is not None:
                    row = self._insert_practice_turn(
                        conn,
                        user_id=user.id,
                        request_id=request_id,
                        idempotency_key=idempotency_key,
                        input_source=input_source,
                        event_type=event_type,
                        status="denied",
                        denial_reason=denied["reason"],
                        reset_at=denied.get("reset_at"),
                        limit_window=denied.get("limit_window"),
                    )
                    result = dict(row)
                    result.update(denied)
                    result["allowed"] = False
                    result["idempotent_replay"] = False
                    result["usage_recorded"] = False
                    return result

                usage_row = conn.execute(
                    """
                    INSERT INTO usage_events
                        (user_id, event_type, occurred_at, request_id)
                    VALUES (%s, %s, %s, %s)
                    RETURNING id
                    """,
                    (user.id, event_type, now, request_id),
                ).fetchone()
                conn.execute(
                    """
                    UPDATE users
                    SET last_message_at = %s
                    WHERE id = %s
                    """,
                    (now, user.id),
                )
                row = self._insert_practice_turn(
                    conn,
                    user_id=user.id,
                    request_id=request_id,
                    idempotency_key=idempotency_key,
                    input_source=input_source,
                    event_type=event_type,
                    status="admitted",
                    usage_event_id=int(usage_row["id"]),
                )
                conn.execute(
                    """
                    UPDATE usage_events
                    SET practice_turn_id = %s
                    WHERE id = %s
                    """,
                    (int(row["id"]), int(usage_row["id"])),
                )
                result = dict(row)
                result["allowed"] = True
                result["reason"] = "ok"
                result["idempotent_replay"] = False
                result["usage_recorded"] = True
                return result

    def _practice_turn_denial(
        self,
        conn: psycopg.Connection,
        *,
        user: UserRecord,
        bot_private: bool,
        is_admin: bool,
        short_limit: int,
        short_since: datetime,
        short_window: timedelta,
        long_limit: int,
        long_since: datetime,
        long_window: timedelta,
    ) -> dict[str, Any] | None:
        if user.ban_status == "permanent":
            return {"reason": "banned"}
        if user.ban_status == "temporary":
            if user.ban_until is None or datetime.now(timezone.utc) < user.ban_until:
                return {"reason": "banned"}
        if bot_private and not is_admin:
            return {"reason": "private"}

        short_count = self._usage_count_since_conn(conn, user.id, short_since)
        if short_count >= short_limit:
            return {
                "reason": "rate_limited",
                "reset_at": self._reset_time_conn(
                    conn, user.id, short_since, short_window
                ),
                "limit_window": "short",
            }
        long_count = self._usage_count_since_conn(conn, user.id, long_since)
        if long_count >= long_limit:
            return {
                "reason": "rate_limited",
                "reset_at": self._reset_time_conn(
                    conn, user.id, long_since, long_window
                ),
                "limit_window": "long",
            }
        return None

    def _usage_count_since_conn(
        self,
        conn: psycopg.Connection,
        user_id: int,
        since: datetime,
    ) -> int:
        row = conn.execute(
            """
            SELECT COUNT(*) AS c FROM usage_events
            WHERE user_id = %s AND occurred_at >= %s
            """,
            (user_id, since),
        ).fetchone()
        return int(row["c"])

    def _reset_time_conn(
        self,
        conn: psycopg.Connection,
        user_id: int,
        since: datetime,
        window: timedelta,
    ) -> datetime:
        row = conn.execute(
            """
            SELECT occurred_at FROM usage_events
            WHERE user_id = %s AND occurred_at >= %s
            ORDER BY occurred_at ASC
            LIMIT 1
            """,
            (user_id, since),
        ).fetchone()
        if row is None:
            return datetime.now(timezone.utc)
        return row["occurred_at"] + window

    def _insert_practice_turn(
        self,
        conn: psycopg.Connection,
        *,
        user_id: int,
        request_id: str,
        idempotency_key: str,
        input_source: str,
        event_type: UsageEventType,
        status: str,
        denial_reason: str | None = None,
        reset_at: datetime | None = None,
        limit_window: str | None = None,
        usage_event_id: int | None = None,
    ) -> dict:
        return conn.execute(
            """
            INSERT INTO practice_turns
                (user_id, request_id, idempotency_key, input_source, event_type,
                 status, denial_reason, reset_at, limit_window, usage_event_id,
                 updated_at)
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            RETURNING *
            """,
            (
                user_id,
                request_id,
                idempotency_key,
                input_source,
                event_type,
                status,
                denial_reason,
                reset_at,
                limit_window,
                usage_event_id,
                datetime.now(timezone.utc),
            ),
        ).fetchone()

    def update_practice_turn_outcome(
        self,
        practice_turn_id: int,
        *,
        status: str,
        latency_ms: int | None = None,
        correction_succeeded: bool | None = None,
        tts_succeeded: bool | None = None,
        error_type: str | None = None,
    ) -> dict:
        with self._connect() as conn:
            row = conn.execute(
                """
                UPDATE practice_turns
                SET status = %s,
                    latency_ms = %s,
                    correction_succeeded = %s,
                    tts_succeeded = %s,
                    error_type = %s,
                    completed_at = NOW(),
                    updated_at = NOW()
                WHERE id = %s
                RETURNING *
                """,
                (
                    status,
                    latency_ms,
                    correction_succeeded,
                    tts_succeeded,
                    error_type,
                    practice_turn_id,
                ),
            ).fetchone()
        return dict(row)

    def get_practice_turn_by_idempotency(
        self, user_id: int, idempotency_key: str
    ) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT * FROM practice_turns
                WHERE user_id = %s AND idempotency_key = %s
                """,
                (user_id, idempotency_key),
            ).fetchone()
        return dict(row) if row is not None else None

    def upsert_practice_replay_summary(
        self,
        *,
        practice_turn_id: int,
        request_id: str,
        user_id: int,
        status: str,
        retained_until: datetime,
        reply_text: str | None = None,
        safe_fallback_text: str | None = None,
        correction_payload: dict | None = None,
        tts_degradation_state: str | None = None,
        audio_reference: str | None = None,
        timings: dict | None = None,
        metadata: dict | None = None,
    ) -> dict:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO practice_replay_summaries
                    (practice_turn_id, request_id, user_id, status, reply_text,
                     safe_fallback_text, correction_payload, tts_degradation_state,
                     audio_reference, timings, metadata, retained_until, updated_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, NOW())
                ON CONFLICT (practice_turn_id) DO UPDATE SET
                    request_id = EXCLUDED.request_id,
                    user_id = EXCLUDED.user_id,
                    status = EXCLUDED.status,
                    reply_text = EXCLUDED.reply_text,
                    safe_fallback_text = EXCLUDED.safe_fallback_text,
                    correction_payload = EXCLUDED.correction_payload,
                    tts_degradation_state = EXCLUDED.tts_degradation_state,
                    audio_reference = EXCLUDED.audio_reference,
                    timings = EXCLUDED.timings,
                    metadata = EXCLUDED.metadata,
                    retained_until = EXCLUDED.retained_until,
                    updated_at = NOW()
                RETURNING *
                """,
                (
                    practice_turn_id,
                    request_id,
                    user_id,
                    status,
                    reply_text,
                    safe_fallback_text,
                    Jsonb(correction_payload or {}),
                    tts_degradation_state,
                    audio_reference,
                    Jsonb(timings or {}),
                    Jsonb(metadata or {}),
                    retained_until,
                ),
            ).fetchone()
        return dict(row)

    def get_practice_replay_summary(
        self,
        *,
        practice_turn_id: int | None = None,
        request_id: str | None = None,
        only_retained: bool = False,
    ) -> dict | None:
        if practice_turn_id is None and request_id is None:
            raise ValueError("practice_turn_id or request_id is required")
        filters: list[str] = []
        params: list[Any] = []
        if practice_turn_id is not None:
            filters.append("practice_turn_id = %s")
            params.append(practice_turn_id)
        if request_id is not None:
            filters.append("request_id = %s")
            params.append(request_id)
        if only_retained:
            filters.append("retained_until >= NOW()")
        with self._connect() as conn:
            row = conn.execute(
                f"""
                SELECT *
                FROM practice_replay_summaries
                WHERE {' AND '.join(filters)}
                ORDER BY updated_at DESC
                LIMIT 1
                """,
                tuple(params),
            ).fetchone()
        return dict(row) if row is not None else None

    def list_retention_policies(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT category, sensitivity, retention_days, purge_action,
                       enabled, updated_at
                FROM retention_policies
                ORDER BY category ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def record_retention_run(
        self,
        *,
        job_type: str,
        category: str,
        status: str,
        started_at: datetime,
        completed_at: datetime | None = None,
        rows_affected: int = 0,
        error_summary: str | None = None,
        policy_snapshot: dict | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO retention_run_history
                    (job_type, category, status, started_at, completed_at,
                     rows_affected, error_summary, policy_snapshot)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    job_type,
                    category,
                    status,
                    started_at,
                    completed_at,
                    rows_affected,
                    error_summary,
                    Jsonb(policy_snapshot or {}),
                ),
            ).fetchone()
        return int(row["id"])

    def list_retention_runs(self, *, limit: int = 50) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, job_type, category, status, started_at, completed_at,
                       rows_affected, error_summary, policy_snapshot
                FROM retention_run_history
                ORDER BY started_at DESC, id DESC
                LIMIT %s
                """,
                (limit,),
            ).fetchall()
        return [dict(row) for row in rows]

    def retention_operations_status(self) -> dict[str, Any]:
        return {
            "policies": self.list_retention_policies(),
            "recent_runs": self.list_retention_runs(limit=25),
        }

    def record_rollup_run(
        self,
        *,
        metric_key: str,
        window_start: datetime,
        window_end: datetime,
        status: str,
        source_window_start: datetime | None = None,
        source_window_end: datetime | None = None,
        started_at: datetime | None = None,
        completed_at: datetime | None = None,
        rows_scanned: int = 0,
        rows_written: int = 0,
        error_summary: str | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO analytics_rollup_runs
                    (metric_key, window_start, window_end, source_window_start,
                     source_window_end, status, started_at, completed_at,
                     rows_scanned, rows_written, error_summary)
                VALUES (%s, %s, %s, %s, %s, %s, COALESCE(%s, NOW()), %s, %s, %s, %s)
                ON CONFLICT (metric_key, window_start, window_end) DO UPDATE SET
                    source_window_start = EXCLUDED.source_window_start,
                    source_window_end = EXCLUDED.source_window_end,
                    status = EXCLUDED.status,
                    completed_at = EXCLUDED.completed_at,
                    rows_scanned = EXCLUDED.rows_scanned,
                    rows_written = EXCLUDED.rows_written,
                    error_summary = EXCLUDED.error_summary
                RETURNING id
                """,
                (
                    metric_key,
                    window_start,
                    window_end,
                    source_window_start,
                    source_window_end,
                    status,
                    started_at,
                    completed_at,
                    rows_scanned,
                    rows_written,
                    error_summary,
                ),
            ).fetchone()
        return int(row["id"])

    def rollup_operations_status(self, *, limit: int = 25) -> dict[str, Any]:
        with self._connect() as conn:
            freshness = conn.execute(
                """
                SELECT metric_key, MAX(computed_at) AS computed_at
                FROM analytics_rollups
                GROUP BY metric_key
                ORDER BY metric_key ASC
                """
            ).fetchall()
            runs = conn.execute(
                """
                SELECT id, metric_key, window_start, window_end, status, started_at,
                       completed_at, rows_scanned, rows_written, error_summary
                FROM analytics_rollup_runs
                ORDER BY started_at DESC, id DESC
                LIMIT %s
                """,
                (limit,),
            ).fetchall()
        return {
            "freshness": [dict(row) for row in freshness],
            "recent_runs": [dict(row) for row in runs],
        }

    def get_request_trace(self, request_id: str) -> dict[str, Any]:
        with self._connect() as conn:
            practice_turn = conn.execute(
                """
                SELECT *
                FROM practice_turns
                WHERE request_id = %s
                ORDER BY created_at DESC
                LIMIT 1
                """,
                (request_id,),
            ).fetchone()
            practice_turn_id = (
                int(practice_turn["id"]) if practice_turn is not None else None
            )
            usage_outcomes = conn.execute(
                """
                SELECT *
                FROM usage_events
                WHERE request_id = %s
                   OR (%s::integer IS NOT NULL AND practice_turn_id = %s)
                ORDER BY occurred_at DESC, id DESC
                """,
                (request_id, practice_turn_id, practice_turn_id),
            ).fetchall()
            provider_events = conn.execute(
                """
                SELECT id, event_name, occurred_at, source_service, user_id,
                       request_id, practice_turn_id, metadata, created_at
                FROM analytics_events
                WHERE request_id = %s
                  AND event_name IN ('provider.call', 'provider.failed', 'provider.fallback')
                ORDER BY occurred_at DESC, id DESC
                """,
                (request_id,),
            ).fetchall()
            integration_errors = conn.execute(
                """
                SELECT id, user_id, step, provider, error_type, error_message,
                       request_id, practice_turn_id, created_at
                FROM integration_errors
                WHERE request_id = %s
                   OR (%s::integer IS NOT NULL AND practice_turn_id = %s)
                ORDER BY created_at DESC, id DESC
                """,
                (request_id, practice_turn_id, practice_turn_id),
            ).fetchall()
            analytics_events = conn.execute(
                """
                SELECT id, event_name, occurred_at, source_service, user_id,
                       request_id, practice_turn_id, feature_key, experiment_key,
                       variant_key, assignment_id, integration_error_id, metadata,
                       created_at
                FROM analytics_events
                WHERE request_id = %s
                   OR (%s::integer IS NOT NULL AND practice_turn_id = %s)
                ORDER BY occurred_at DESC, id DESC
                LIMIT 200
                """,
                (request_id, practice_turn_id, practice_turn_id),
            ).fetchall()
            audit_entries = conn.execute(
                """
                SELECT id, actor, action, target_type, target_key,
                       old_value_summary, new_value_summary, source, request_id,
                       practice_turn_id, created_at
                FROM audit_log
                WHERE request_id = %s
                   OR (%s::integer IS NOT NULL AND practice_turn_id = %s)
                ORDER BY created_at DESC, id DESC
                LIMIT 100
                """,
                (request_id, practice_turn_id, practice_turn_id),
            ).fetchall()
        return {
            "request_id": request_id,
            "practice_turn": dict(practice_turn) if practice_turn is not None else None,
            "usage_outcomes": [dict(row) for row in usage_outcomes],
            "provider_events": [dict(row) for row in provider_events],
            "integration_errors": [dict(row) for row in integration_errors],
            "analytics_events": [dict(row) for row in analytics_events],
            "audit_entries": [dict(row) for row in audit_entries],
        }

    def count_usage_events_since(self, user_id: int, since: datetime) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM usage_events
                WHERE user_id = %s AND occurred_at >= %s
                """,
                (user_id, since),
            ).fetchone()
        return int(row["c"])

    def oldest_usage_event_since(
        self, user_id: int, since: datetime
    ) -> datetime | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT occurred_at FROM usage_events
                WHERE user_id = %s AND occurred_at >= %s
                ORDER BY occurred_at ASC
                LIMIT 1
                """,
                (user_id, since),
            ).fetchone()
        if row is None:
            return None
        return row["occurred_at"]

    def get_config(self, key: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT value FROM app_config WHERE key = %s", (key,)
            ).fetchone()
        if row is None:
            return None
        return row["value"]

    def set_config(self, key: str, value: str) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO app_config (key, value, updated_at)
                VALUES (%s, %s, %s)
                ON CONFLICT(key) DO UPDATE SET
                    value = EXCLUDED.value,
                    updated_at = EXCLUDED.updated_at
                """,
                (key, value, now),
            )

    def get_all_config(self) -> dict[str, str]:
        with self._connect() as conn:
            rows = conn.execute("SELECT key, value FROM app_config").fetchall()
        return {row["key"]: row["value"] for row in rows}

    def get_config_metadata(self, key: str) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM app_config_metadata WHERE key = %s",
                (key,),
            ).fetchone()
        return dict(row) if row is not None else None

    def list_config_metadata(self) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT m.*, c.value AS current_value
                FROM app_config_metadata m
                LEFT JOIN app_config c ON c.key = m.key
                WHERE m.is_secret = FALSE
                ORDER BY m.group_name ASC, m.display_order ASC, m.key ASC
                """
            ).fetchall()
        return [dict(row) for row in rows]

    def insert_audit_log(
        self,
        *,
        actor: str | None,
        action: str,
        target_type: str,
        target_key: str,
        old_value_summary: dict | None = None,
        new_value_summary: dict | None = None,
        source: str = "admin",
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO audit_log
                    (actor, action, target_type, target_key, old_value_summary,
                     new_value_summary, source, request_id, practice_turn_id)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    actor,
                    action,
                    target_type,
                    target_key,
                    Jsonb(old_value_summary or {}),
                    Jsonb(new_value_summary or {}),
                    source,
                    request_id,
                    practice_turn_id,
                ),
            ).fetchone()
        return int(row["id"])

    def list_audit_log(
        self,
        *,
        days: int = 30,
        actor: str | None = None,
        target_type: str | None = None,
        target_key: str | None = None,
        action: str | None = None,
        limit: int = 100,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        filters = ["created_at >= %s"]
        params: list = [since]
        for column, value in (
            ("actor", actor),
            ("target_type", target_type),
            ("target_key", target_key),
            ("action", action),
        ):
            if value:
                filters.append(f"{column} = %s")
                params.append(value)
        where = " AND ".join(filters)
        with self._connect() as conn:
            total = conn.execute(
                f"SELECT COUNT(*) AS count FROM audit_log WHERE {where}",
                tuple(params),
            ).fetchone()["count"]
            rows = conn.execute(
                f"""
                SELECT *
                FROM audit_log
                WHERE {where}
                ORDER BY created_at DESC, id DESC
                LIMIT %s OFFSET %s
                """,
                (*params, limit, offset),
            ).fetchall()
        return [dict(row) for row in rows], int(total)

    def seed_config_defaults(self) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            for key, value in _CONFIG_DEFAULTS.items():
                conn.execute(
                    """
                    INSERT INTO app_config (key, value, updated_at)
                    VALUES (%s, %s, %s)
                    ON CONFLICT(key) DO NOTHING
                    """,
                    (key, value, now),
                )

    def backfill_users(self) -> None:
        now = datetime.now(timezone.utc)
        admin_ids = list(self._admin_telegram_ids) if self._admin_telegram_ids else [0]
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO users (id, first_seen_at, last_seen_at, is_admin)
                SELECT us.user_id,
                    COALESCE(
                        (SELECT MIN(ch.created_at) FROM conversation_history ch
                         WHERE ch.user_id = us.user_id),
                        %s
                    ),
                    COALESCE(
                        (SELECT MAX(ch.created_at) FROM conversation_history ch
                         WHERE ch.user_id = us.user_id),
                        %s
                    ),
                    us.user_id = ANY(%s)
                FROM user_settings us
                ON CONFLICT(id) DO NOTHING
                """,
                (now, now, admin_ids),
            )

    def count_active_users(self, days: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(DISTINCT user_id) AS c FROM usage_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
        return int(row["c"])

    def count_billable_users(self, days: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(DISTINCT user_id) AS c FROM usage_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                  AND event_type IN ('message', 'voice_message')
                """,
                (days,),
            ).fetchone()
        return int(row["c"])

    def count_billable_turns(self, days: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM usage_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                  AND event_type IN ('message', 'voice_message')
                """,
                (days,),
            ).fetchone()
        return int(row["c"])

    def count_successful_practice_turns(self, days: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM practice_turns
                WHERE created_at >= NOW() - make_interval(days => %s)
                  AND status IN ('completed', 'degraded')
                """,
                (days,),
            ).fetchone()
        return int(row["c"])

    def count_new_users(self, days: int) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM users
                WHERE first_seen_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
        return int(row["c"])

    def count_total_users(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) AS c FROM users").fetchone()
        return int(row["c"])

    def settings_distribution(self, column: str) -> list[dict]:
        allowed = {
            "level",
            "topic",
            "reply_mode",
            "corrections",
            "ui_lang",
            "explanation_lang",
            "voice_speed",
            "pronouns",
        }
        if column not in allowed:
            raise ValueError(f"Invalid settings column: {column}")
        label_expr = column
        if column == "corrections":
            label_expr = "COALESCE(corrections, 'auto')"
        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT {label_expr} AS label, COUNT(*) AS count
                FROM user_settings
                GROUP BY {label_expr}
                ORDER BY count DESC
                """
            ).fetchall()
        return [{"label": str(row["label"]), "count": row["count"]} for row in rows]

    def usage_event_mix(self, days: int) -> dict[str, int]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT event_type, COUNT(*) AS count FROM usage_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                GROUP BY event_type
                """,
                (days,),
            ).fetchall()
        return {row["event_type"]: int(row["count"]) for row in rows}

    def retention_cohorts(self, days: int = 30) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                WITH cohorts AS (
                    SELECT id,
                           DATE(first_seen_at) AS cohort_date
                    FROM users
                    WHERE first_seen_at >= NOW() - make_interval(days => %s)
                )
                SELECT c.cohort_date,
                       COUNT(*) AS cohort_size,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.id
                                 AND DATE(e.occurred_at) = c.cohort_date + 1
                           )
                       ) AS d1,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.id
                                 AND DATE(e.occurred_at) = c.cohort_date + 7
                           )
                       ) AS d7,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.id
                                 AND DATE(e.occurred_at) = c.cohort_date + 30
                           )
                       ) AS d30
                FROM cohorts c
                GROUP BY c.cohort_date
                ORDER BY c.cohort_date DESC
                """,
                (days,),
            ).fetchall()
        result = []
        for row in rows:
            size = int(row["cohort_size"])
            result.append(
                {
                    "cohort_date": str(row["cohort_date"]),
                    "cohort_size": size,
                    "d1_pct": round(100 * int(row["d1"]) / size, 1) if size else 0,
                    "d7_pct": round(100 * int(row["d7"]) / size, 1) if size else 0,
                    "d30_pct": round(100 * int(row["d30"]) / size, 1) if size else 0,
                }
            )
        return result

    def activation_funnel(self, days: int = 30) -> dict[str, int]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT
                    COUNT(DISTINCT user_id) FILTER (WHERE event_name = 'user.started') AS started,
                    COUNT(DISTINCT user_id) FILTER (WHERE event_name = 'onboarding.completed') AS onboarded
                FROM analytics_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
            practice = conn.execute(
                """
                SELECT
                    COUNT(DISTINCT user_id) AS first_practice_submitted,
                    COUNT(DISTINCT user_id) FILTER (WHERE status IN ('completed', 'degraded')) AS first_reply_received
                FROM practice_turns
                WHERE created_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
            second_session = conn.execute(
                """
                SELECT COUNT(*) AS c
                FROM (
                    SELECT user_id
                    FROM usage_events
                    WHERE occurred_at >= NOW() - make_interval(days => %s)
                    GROUP BY user_id
                    HAVING COUNT(DISTINCT DATE(occurred_at)) >= 2
                ) repeat_users
                """,
                (days,),
            ).fetchone()
        return {
            "started": int(row["started"] or 0),
            "onboarded": int(row["onboarded"] or 0),
            "first_practice_submitted": int(practice["first_practice_submitted"] or 0),
            "first_reply_received": int(practice["first_reply_received"] or 0),
            "second_session_return": int(second_session["c"] or 0),
        }

    def practice_outcome_counts(self, days: int = 30) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT status, input_source, COUNT(*) AS count
                FROM practice_turns
                WHERE created_at >= NOW() - make_interval(days => %s)
                GROUP BY status, input_source
                ORDER BY status ASC, input_source ASC
                """,
                (days,),
            ).fetchall()
        return [dict(row) for row in rows]

    def learning_loop_metrics(self, days: int = 30) -> dict[str, int]:
        with self._connect() as conn:
            correction = conn.execute(
                """
                SELECT COUNT(*) AS c FROM analytics_events
                WHERE event_name = 'correction.completed'
                  AND occurred_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
            stt_reports = conn.execute(
                """
                SELECT COUNT(*) AS c FROM stt_reports
                WHERE created_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
            provider_failures = conn.execute(
                """
                SELECT COUNT(*) AS c FROM analytics_events
                WHERE event_name IN ('provider.failed', 'integration.error')
                  AND occurred_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
            repeat_practice = conn.execute(
                """
                SELECT COUNT(*) AS c
                FROM (
                    SELECT user_id
                    FROM usage_events
                    WHERE occurred_at >= NOW() - make_interval(days => %s)
                    GROUP BY user_id
                    HAVING COUNT(*) >= 2
                ) repeat_users
                """,
                (days,),
            ).fetchone()
        return {
            "correction_completed": int(correction["c"]),
            "stt_reports": int(stt_reports["c"]),
            "provider_failures": int(provider_failures["c"]),
            "repeat_practice_users": int(repeat_practice["c"]),
        }

    def product_metrics(self, days: int = 30) -> dict:
        return {
            "activation_funnel": self.activation_funnel(days),
            "practice_outcomes": self.practice_outcome_counts(days),
            "learning_loop": self.learning_loop_metrics(days),
            "billable_turns": self.count_billable_turns(days),
            "successful_practice_turns": self.count_successful_practice_turns(days),
        }

    def architecture_health(self, days: int = 7) -> dict:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT
                    COALESCE(percentile_cont(0.95) WITHIN GROUP (
                        ORDER BY (metadata->>'latency_ms')::integer
                    ), 0) AS provider_p95_ms,
                    COUNT(*) FILTER (WHERE event_name = 'provider.failed') AS provider_failures,
                    COUNT(*) FILTER (WHERE event_name = 'provider.fallback') AS provider_fallbacks
                FROM analytics_events
                WHERE occurred_at >= NOW() - make_interval(days => %s)
                  AND event_name IN ('provider.call', 'provider.failed', 'provider.fallback')
                  AND (
                      event_name <> 'provider.call'
                      OR metadata ? 'latency_ms'
                  )
                """,
                (days,),
            ).fetchone()
            denials = conn.execute(
                """
                SELECT COUNT(*) AS c FROM practice_turns
                WHERE created_at >= NOW() - make_interval(days => %s)
                  AND status = 'denied'
                  AND denial_reason = 'rate_limited'
                """,
                (days,),
            ).fetchone()
            stt_reports = conn.execute(
                """
                SELECT COUNT(*) AS c FROM stt_reports
                WHERE created_at >= NOW() - make_interval(days => %s)
                """,
                (days,),
            ).fetchone()
        return {
            "provider_p95_ms": int(row["provider_p95_ms"] or 0),
            "provider_failures": int(row["provider_failures"] or 0),
            "provider_fallbacks": int(row["provider_fallbacks"] or 0),
            "rate_limit_denials": int(denials["c"] or 0),
            "stt_reports": int(stt_reports["c"] or 0),
        }

    def rebuild_analytics_rollups(self, days: int = 30) -> None:
        window_end = datetime.now(timezone.utc)
        window_start = window_end - timedelta(days=days)
        metrics = self.product_metrics(days)
        rows: list[tuple[str, dict, int | float]] = [
            ("billable_turns", {}, metrics["billable_turns"]),
            ("successful_practice_turns", {}, metrics["successful_practice_turns"]),
        ]
        for key, value in metrics["activation_funnel"].items():
            rows.append(("activation_funnel", {"step": key}, value))
        for row in metrics["practice_outcomes"]:
            rows.append(
                (
                    "practice_outcome",
                    {"status": row["status"], "input_source": row["input_source"]},
                    int(row["count"]),
                )
            )
        with self._connect() as conn:
            conn.execute(
                """
                DELETE FROM analytics_rollups
                WHERE window_start = %s AND window_end = %s
                """,
                (window_start, window_end),
            )
            for metric_key, dimensions, value in rows:
                conn.execute(
                    """
                    INSERT INTO analytics_rollups
                        (metric_key, window_start, window_end, dimensions, value, computed_at)
                    VALUES (%s, %s, %s, %s, %s, NOW())
                    ON CONFLICT (metric_key, window_start, window_end, dimensions)
                    DO UPDATE SET value = EXCLUDED.value, computed_at = EXCLUDED.computed_at
                    """,
                    (metric_key, window_start, window_end, Jsonb(dimensions), value),
                )

    def count_messages_today(self) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT COUNT(*) AS c FROM usage_events
                WHERE occurred_at >= DATE_TRUNC('day', NOW())
                """
            ).fetchone()
        return int(row["c"])

    def get_last_assistant_message(self, user_id: int) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT content FROM conversation_history
                WHERE user_id = %s AND role = 'assistant'
                ORDER BY id DESC LIMIT 1
                """,
                (user_id,),
            ).fetchone()
        if row is None:
            return None
        return str(row["content"])

    def put_voice_transcript_meta(
        self,
        *,
        chat_id: int,
        message_id: int,
        user_id: int,
        transcript_text: str,
        voice_file_id: str,
    ) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO voice_transcript_meta
                    (chat_id, message_id, user_id, transcript_text, voice_file_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s)
                ON CONFLICT (chat_id, message_id) DO UPDATE SET
                    transcript_text = EXCLUDED.transcript_text,
                    voice_file_id = EXCLUDED.voice_file_id
                """,
                (chat_id, message_id, user_id, transcript_text, voice_file_id, now),
            )

    def get_voice_transcript_meta(
        self, chat_id: int, message_id: int
    ) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT user_id, transcript_text, voice_file_id
                FROM voice_transcript_meta
                WHERE chat_id = %s AND message_id = %s
                """,
                (chat_id, message_id),
            ).fetchone()
        return dict(row) if row else None

    def insert_stt_report(
        self,
        *,
        user_id: int,
        chat_id: int,
        message_id: int,
        transcript_text: str,
        voice_file_id: str,
    ) -> bool:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO stt_reports
                    (user_id, chat_id, message_id, transcript_text, voice_file_id,
                     status, created_at)
                VALUES (%s, %s, %s, %s, %s, 'pending', %s)
                ON CONFLICT (chat_id, message_id) DO NOTHING
                RETURNING id
                """,
                (user_id, chat_id, message_id, transcript_text, voice_file_id, now),
            ).fetchone()
        return row is not None

    def get_stt_report_by_message(self, chat_id: int, message_id: int) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT id, user_id, status, created_at
                FROM stt_reports
                WHERE chat_id = %s AND message_id = %s
                """,
                (chat_id, message_id),
            ).fetchone()
        return dict(row) if row else None

    def list_stt_reports(
        self,
        *,
        status: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[dict], int]:
        clauses = []
        params: list[object] = []
        if status:
            clauses.append("status = %s")
            params.append(status)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with self._connect() as conn:
            total_row = conn.execute(
                f"SELECT COUNT(*) AS c FROM stt_reports {where}",
                tuple(params),
            ).fetchone()
            rows = conn.execute(
                f"""
                SELECT id, user_id, chat_id, message_id, transcript_text, voice_file_id,
                       status, created_at, processed_at
                FROM stt_reports
                {where}
                ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
                LIMIT %s OFFSET %s
                """,
                (*params, limit, offset),
            ).fetchall()
        return [dict(row) for row in rows], int(total_row["c"])

    def mark_stt_report_processed(self, report_id: int) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE stt_reports
                SET status = 'processed', processed_at = %s
                WHERE id = %s
                """,
                (now, report_id),
            )

    def resolve_or_create_identity(
        self,
        provider: str,
        provider_id: str,
        username: str | None = None,
        first_name: str | None = None,
    ) -> int:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            row = conn.execute(
                "SELECT user_id FROM user_identities WHERE provider = %s AND provider_id = %s",
                (provider, provider_id),
            ).fetchone()
            if row is not None:
                user_id = row["user_id"]
                conn.execute(
                    """
                    UPDATE users SET
                        last_seen_at = %s,
                        username = COALESCE(%s, username),
                        first_name = COALESCE(%s, first_name)
                    WHERE id = %s
                    """,
                    (now, username, first_name, user_id),
                )
                return user_id

            is_admin = False
            if provider == "telegram":
                try:
                    is_admin = int(provider_id) in self._admin_telegram_ids
                except ValueError:
                    pass

            user_row = conn.execute(
                """
                INSERT INTO users (username, first_name, first_seen_at, last_seen_at, is_admin)
                VALUES (%s, %s, %s, %s, %s)
                RETURNING id
                """,
                (username, first_name, now, now, is_admin),
            ).fetchone()
            user_id = user_row["id"]

            conn.execute(
                """
                INSERT INTO user_identities (user_id, provider, provider_id)
                VALUES (%s, %s, %s)
                """,
                (user_id, provider, provider_id),
            )
            return user_id

    def get_telegram_provider_id(self, user_id: int) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT provider_id FROM user_identities WHERE user_id = %s AND provider = 'telegram'",
                (user_id,),
            ).fetchone()
        return row["provider_id"] if row is not None else None

    def link_identity(self, user_id: int, provider: str, provider_id: str) -> None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT user_id FROM user_identities WHERE provider = %s AND provider_id = %s",
                (provider, provider_id),
            ).fetchone()
            if row is not None:
                linked_user_id = row["user_id"]
                if linked_user_id == user_id:
                    return
                with conn.transaction():
                    self._merge_accounts_conn(conn, primary_id=user_id, secondary_id=linked_user_id)
                return

            conn.execute(
                """
                INSERT INTO user_identities (user_id, provider, provider_id)
                VALUES (%s, %s, %s)
                """,
                (user_id, provider, provider_id),
            )

    def _merge_accounts_conn(self, conn, primary_id: int, secondary_id: int) -> None:
        conn.execute(
            "UPDATE user_identities SET user_id = %s WHERE user_id = %s",
            (primary_id, secondary_id),
        )
        conn.execute("DELETE FROM user_settings WHERE user_id = %s", (secondary_id,))

        conn.execute(
            """
            DELETE FROM feature_flag_overrides WHERE user_id = %s AND feature_key IN (
                SELECT feature_key FROM feature_flag_overrides WHERE user_id = %s
            )
            """,
            (secondary_id, primary_id),
        )
        conn.execute(
            "UPDATE feature_flag_overrides SET user_id = %s WHERE user_id = %s",
            (primary_id, secondary_id),
        )

        conn.execute(
            """
            DELETE FROM feature_assignments WHERE user_id = %s AND feature_key IN (
                SELECT feature_key FROM feature_assignments WHERE user_id = %s
            )
            """,
            (secondary_id, primary_id),
        )
        conn.execute(
            "UPDATE feature_assignments SET user_id = %s WHERE user_id = %s",
            (primary_id, secondary_id),
        )

        conn.execute(
            """
            DELETE FROM experiment_assignments WHERE user_id = %s AND experiment_key IN (
                SELECT experiment_key FROM experiment_assignments WHERE user_id = %s
            )
            """,
            (secondary_id, primary_id),
        )
        conn.execute(
            "UPDATE experiment_assignments SET user_id = %s WHERE user_id = %s",
            (primary_id, secondary_id),
        )

        conn.execute(
            """
            DELETE FROM practice_turns WHERE user_id = %s AND idempotency_key IN (
                SELECT idempotency_key FROM practice_turns WHERE user_id = %s
            )
            """,
            (secondary_id, primary_id),
        )
        conn.execute(
            "UPDATE practice_turns SET user_id = %s WHERE user_id = %s",
            (primary_id, secondary_id),
        )

        for table in (
            "chat_turns",
            "conversation_history",
            "usage_events",
            "analytics_events",
            "llm_logs",
            "stt_logs",
            "tts_logs",
            "integration_errors",
            "stt_reports",
        ):
            conn.execute(
                f"UPDATE {table} SET user_id = %s WHERE user_id = %s",
                (primary_id, secondary_id),
            )

        conn.execute("DELETE FROM users WHERE id = %s", (secondary_id,))

    def insert_chat_turn(
        self,
        user_id: int,
        input_source: str,
        user_content: str,
        ai_reply_text: str,
        correction: dict | None = None,
        has_audio: bool = False,
        practice_turn_id: int | None = None,
        source_platform: str = "telegram",
    ) -> int:
        import json
        correction_json = json.dumps(correction) if correction is not None else None
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO chat_turns
                (user_id, input_source, source_platform, user_content, ai_reply_text, correction, has_audio, practice_turn_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, NOW())
                RETURNING id
                """,
                (user_id, input_source, source_platform, user_content, ai_reply_text, correction_json, has_audio, practice_turn_id),
            ).fetchone()
        return int(row["id"])

    def get_chat_history(
        self, user_id: int, limit: int = 50, before_id: int | None = None
    ) -> tuple[list[dict], int | None]:
        query_limit = min(max(1, limit), 100)
        params = [user_id]
        where_clause = ""
        if before_id is not None:
            where_clause = "AND id < %s"
            params.append(before_id)
        params.append(query_limit + 1)

        with self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT id, input_source, source_platform, user_content, ai_reply_text, correction, has_audio, created_at
                FROM chat_turns
                WHERE user_id = %s {where_clause}
                ORDER BY id DESC
                LIMIT %s
                """,
                tuple(params),
            ).fetchall()

        turns = [dict(row) for row in rows]
        next_cursor = None
        if len(turns) > query_limit:
            next_cursor = turns[query_limit - 1]["id"]
            turns = turns[:query_limit]

        return turns, next_cursor

    def get_linked_providers(self, user_id: int) -> list[str]:
        with self._connect() as conn:
            rows = conn.execute(
                "SELECT provider FROM user_identities WHERE user_id = %s",
                (user_id,),
            ).fetchall()
        return [row["provider"] for row in rows]

    def create_stt_eval_run(self) -> int:
        from datetime import datetime, timezone
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO stt_eval_runs (status, created_at)
                VALUES ('running', %s)
                RETURNING id
                """,
                (datetime.now(timezone.utc),),
            ).fetchone()
        return int(row["id"])

    def complete_stt_eval_run(self, run_id: int, status: str) -> None:
        from datetime import datetime, timezone
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE stt_eval_runs
                SET status = %s, completed_at = %s
                WHERE id = %s
                """,
                (status, datetime.now(timezone.utc), run_id),
            )

    def add_stt_eval_item(
        self,
        *,
        run_id: int,
        provider: str,
        model: str,
        audio_file: str,
        ground_truth: str,
        transcription: str | None = None,
        raw_response: str | None = None,
        latency_ms: int | None = None,
        error_message: str | None = None,
        status: str,
        wer: float | None = None,
        cer: float | None = None,
        semantic_score: int | None = None,
    ) -> int:
        with self._connect() as conn:
            row = conn.execute(
                """
                INSERT INTO stt_eval_items (
                    run_id, provider, model, audio_file, ground_truth, transcription,
                    raw_response, latency_ms, error_message, status, wer, cer, semantic_score
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    run_id,
                    provider,
                    model,
                    audio_file,
                    ground_truth,
                    transcription,
                    raw_response,
                    latency_ms,
                    error_message,
                    status,
                    wer,
                    cer,
                    semantic_score,
                ),
            ).fetchone()
        return int(row["id"])

    def list_stt_eval_runs(self, limit: int = 50, offset: int = 0) -> tuple[list[dict], int]:
        with self._connect() as conn:
            total_row = conn.execute("SELECT COUNT(*) AS c FROM stt_eval_runs").fetchone()
            rows = conn.execute(
                """
                SELECT 
                    r.id, 
                    r.status, 
                    r.created_at, 
                    r.completed_at,
                    COUNT(i.id) AS total_samples,
                    string_agg(DISTINCT concat(i.provider, '/', i.model), ', ') AS models_evaluated,
                    COALESCE(AVG(i.latency_ms), 0) AS avg_latency_ms,
                    COALESCE(AVG(CASE WHEN i.status = 'success' THEN 100.0 ELSE 0.0 END), 0) AS success_rate,
                    COALESCE(AVG(i.wer), 0) AS avg_wer,
                    COALESCE(AVG(i.cer), 0) AS avg_cer,
                    COALESCE(AVG(i.semantic_score), 0) AS avg_semantic_score
                FROM stt_eval_runs r
                LEFT JOIN stt_eval_items i ON r.id = i.run_id
                GROUP BY r.id
                ORDER BY r.created_at DESC
                LIMIT %s OFFSET %s
                """,
                (limit, offset),
            ).fetchall()
        
        runs = []
        for row in rows:
            d = dict(row)
            d["success_rate"] = float(d["success_rate"])
            d["avg_wer"] = float(d["avg_wer"])
            d["avg_cer"] = float(d["avg_cer"])
            d["avg_semantic_score"] = float(d["avg_semantic_score"])
            d["avg_latency_ms"] = float(d["avg_latency_ms"])
            d["models_evaluated"] = d["models_evaluated"].split(", ") if d["models_evaluated"] else []
            runs.append(d)
            
        return runs, int(total_row["c"])

    def get_stt_eval_run_models(self, run_id: int) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT 
                    provider,
                    model,
                    COUNT(id) AS total_samples,
                    SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS success_count,
                    COALESCE(AVG(latency_ms), 0) AS avg_latency_ms,
                    COALESCE(AVG(wer), 0) AS avg_wer,
                    COALESCE(AVG(cer), 0) AS avg_cer,
                    COALESCE(AVG(semantic_score), 0) AS avg_semantic_score
                FROM stt_eval_items
                WHERE run_id = %s
                GROUP BY provider, model
                ORDER BY provider, model
                """,
                (run_id,),
            ).fetchall()
            
        models = []
        for row in rows:
            d = dict(row)
            d["success_count"] = int(d["success_count"])
            d["avg_latency_ms"] = float(d["avg_latency_ms"])
            d["avg_wer"] = float(d["avg_wer"])
            d["avg_cer"] = float(d["avg_cer"])
            d["avg_semantic_score"] = float(d["avg_semantic_score"])
            models.append(d)
            
        return models

    def get_stt_eval_run_model_items(self, run_id: int, provider: str, model: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT id, run_id, provider, model, audio_file, ground_truth, transcription,
                       raw_response, latency_ms, error_message, status, wer, cer, semantic_score
                FROM stt_eval_items
                WHERE run_id = %s AND provider = %s AND model = %s
                ORDER BY audio_file
                """,
                (run_id, provider, model),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_stt_eval_item(self, item_id: int) -> dict | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM stt_eval_items WHERE id = %s",
                (item_id,),
            ).fetchone()
        return dict(row) if row else None

    def update_stt_eval_item(
        self,
        *,
        item_id: int,
        transcription: str | None,
        raw_response: str | None,
        latency_ms: int | None,
        error_message: str | None,
        status: str,
        wer: float | None,
        cer: float | None,
        semantic_score: int | None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE stt_eval_items
                SET transcription = %s,
                    raw_response = %s,
                    latency_ms = %s,
                    error_message = %s,
                    status = %s,
                    wer = %s,
                    cer = %s,
                    semantic_score = %s
                WHERE id = %s
                """,
                (
                    transcription,
                    raw_response,
                    latency_ms,
                    error_message,
                    status,
                    wer,
                    cer,
                    semantic_score,
                    item_id,
                ),
            )

    def get_latest_eval_for_models(self) -> dict[str, dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                WITH latest_runs AS (
                    SELECT DISTINCT ON (i.provider, i.model)
                        i.provider,
                        i.model,
                        i.run_id,
                        r.created_at
                    FROM stt_eval_items i
                    JOIN stt_eval_runs r ON i.run_id = r.id
                    ORDER BY i.provider, i.model, r.created_at DESC, i.run_id DESC
                )
                SELECT
                    lr.provider,
                    lr.model,
                    lr.run_id,
                    AVG(i.wer) AS wer,
                    AVG(i.cer) AS cer,
                    AVG(i.semantic_score) AS semantic_score,
                    AVG(i.latency_ms) AS latency_ms,
                    CASE
                        WHEN BOOL_AND(i.status = 'success') THEN 'success'
                        ELSE 'failed'
                    END AS status,
                    lr.created_at
                FROM latest_runs lr
                JOIN stt_eval_items i
                  ON i.run_id = lr.run_id
                 AND i.provider = lr.provider
                 AND i.model = lr.model
                GROUP BY lr.provider, lr.model, lr.run_id, lr.created_at
                ORDER BY lr.provider, lr.model
                """
            ).fetchall()
        
        res = {}
        for row in rows:
            d = dict(row)
            d["wer"] = float(d["wer"]) if d["wer"] is not None else None
            d["cer"] = float(d["cer"]) if d["cer"] is not None else None
            d["semantic_score"] = float(d["semantic_score"]) if d["semantic_score"] is not None else None
            d["latency_ms"] = float(d["latency_ms"]) if d["latency_ms"] is not None else None
            # Return keyed by "provider/model" for easy frontend templates check
            key = f"{d['provider']}/{d['model']}"
            res[key] = d
        return res

    def get_model_history(self, provider: str, model: str) -> list[dict]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT 
                    r.id AS run_id,
                    r.created_at,
                    r.status AS run_status,
                    COUNT(i.id) AS total_samples,
                    SUM(CASE WHEN i.status = 'success' THEN 1 ELSE 0 END) AS success_count,
                    COALESCE(AVG(i.latency_ms), 0) AS avg_latency_ms,
                    COALESCE(AVG(i.wer), 0) AS avg_wer,
                    COALESCE(AVG(i.cer), 0) AS avg_cer,
                    COALESCE(AVG(i.semantic_score), 0) AS avg_semantic_score
                FROM stt_eval_runs r
                JOIN stt_eval_items i ON r.id = i.run_id
                WHERE i.provider = %s AND i.model = %s
                GROUP BY r.id, r.created_at, r.status
                ORDER BY r.created_at DESC
                """,
                (provider, model),
            ).fetchall()
        
        res = []
        for row in rows:
            d = dict(row)
            d["success_count"] = int(d["success_count"])
            d["avg_latency_ms"] = float(d["avg_latency_ms"])
            d["avg_wer"] = float(d["avg_wer"])
            d["avg_cer"] = float(d["avg_cer"])
            d["avg_semantic_score"] = float(d["avg_semantic_score"])
            res.append(d)
        return res

    def insert_phrase_of_the_day(self, phrase_text: str, translation: str, examples: list[str], date_sent: datetime) -> dict:
        with self._connect() as conn:
            return conn.execute(
                """
                INSERT INTO phrase_of_the_day (phrase_text, translation, examples, date_sent)
                VALUES (%s, %s, %s, %s)
                RETURNING *
                """,
                (phrase_text, translation, Jsonb(examples) if examples else None, date_sent),
            ).fetchone()

    def get_phrase_of_the_day(self, date_sent: date) -> dict | None:
        with self._connect() as conn:
            return conn.execute(
                "SELECT * FROM phrase_of_the_day WHERE date(date_sent) = %s", (date_sent,)
            ).fetchone()

    def get_pending_phrase_broadcast(self) -> dict | None:
        with self._connect() as conn:
            return conn.execute(
                "SELECT * FROM phrase_of_the_day WHERE telegram_broadcasted = FALSE ORDER BY date_sent ASC LIMIT 1"
            ).fetchone()

    def mark_phrase_broadcasted(self, phrase_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE phrase_of_the_day SET telegram_broadcasted = TRUE WHERE id = %s",
                (phrase_id,)
            )

    def get_all_phrases_of_the_day(self) -> list[dict]:
        with self._connect() as conn:
            return conn.execute(
                "SELECT * FROM phrase_of_the_day ORDER BY date_sent DESC"
            ).fetchall()

    def increment_phrase_useful(self, phrase_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE phrase_of_the_day SET useful_count = useful_count + 1 WHERE id = %s",
                (phrase_id,)
            )

    def increment_phrase_not_useful(self, phrase_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                "UPDATE phrase_of_the_day SET not_useful_count = not_useful_count + 1 WHERE id = %s",
                (phrase_id,)
            )

