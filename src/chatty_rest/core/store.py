from __future__ import annotations

from datetime import datetime, timedelta, timezone

import psycopg
from psycopg.rows import dict_row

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

_SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS user_settings (
    user_id BIGINT PRIMARY KEY,
    level TEXT NOT NULL,
    topic TEXT NOT NULL,
    corrections TEXT,
    corrections_explicit BOOLEAN NOT NULL DEFAULT FALSE,
    reply_mode TEXT NOT NULL DEFAULT 'voice',
    voice_speed TEXT NOT NULL DEFAULT 'normal',
    ui_lang TEXT NOT NULL,
    explanation_lang TEXT NOT NULL,
    explanations_in_your_language BOOLEAN NOT NULL DEFAULT TRUE,
    pronouns TEXT,
    session_topic_text TEXT,
    pending_action TEXT,
    awaiting_topic_change_opener BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS conversation_history (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    role TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_history_user
ON conversation_history(user_id, id);

CREATE TABLE IF NOT EXISTS voice_reply_transcriptions (
    chat_id BIGINT NOT NULL,
    message_id BIGINT NOT NULL,
    text TEXT NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE IF NOT EXISTS llm_logs (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT,
    pass_type TEXT,
    model TEXT,
    latency_ms INTEGER,
    input_preview TEXT,
    output_preview TEXT,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS stt_logs (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT,
    model TEXT,
    audio_size INTEGER,
    latency_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS tts_logs (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT,
    model TEXT,
    text_length INTEGER,
    latency_ms INTEGER,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
    telegram_user_id BIGINT PRIMARY KEY,
    username TEXT,
    first_name TEXT,
    first_seen_at TIMESTAMPTZ NOT NULL,
    last_seen_at TIMESTAMPTZ NOT NULL,
    last_message_at TIMESTAMPTZ,
    ban_status TEXT NOT NULL DEFAULT 'none',
    ban_until TIMESTAMPTZ,
    is_admin BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS usage_events (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    event_type TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_usage_events_user_time
ON usage_events(user_id, occurred_at DESC);

CREATE TABLE IF NOT EXISTS app_config (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL
);

CREATE TABLE IF NOT EXISTS integration_errors (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT,
    step TEXT NOT NULL,
    provider TEXT,
    error_type TEXT NOT NULL,
    error_message TEXT NOT NULL,
    traceback TEXT,
    details TEXT,
    created_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_integration_errors_created
ON integration_errors(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_integration_errors_step_created
ON integration_errors(step, created_at DESC);

CREATE TABLE IF NOT EXISTS voice_transcript_meta (
    chat_id BIGINT NOT NULL,
    message_id BIGINT NOT NULL,
    user_id BIGINT NOT NULL,
    transcript_text TEXT NOT NULL,
    voice_file_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (chat_id, message_id)
);

CREATE TABLE IF NOT EXISTS stt_reports (
    id BIGSERIAL PRIMARY KEY,
    user_id BIGINT NOT NULL,
    chat_id BIGINT NOT NULL,
    message_id BIGINT NOT NULL,
    transcript_text TEXT NOT NULL,
    voice_file_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TIMESTAMPTZ NOT NULL,
    processed_at TIMESTAMPTZ,
    UNIQUE (chat_id, message_id)
);

CREATE INDEX IF NOT EXISTS idx_stt_reports_status_created
ON stt_reports(status, created_at DESC);
"""

_CONFIG_DEFAULTS: dict[str, str] = {
    "bot_private": "false",
    "maintenance_message": "The bot is down for maintenance at the moment. Please try again later.",
    "rate_limit_short_count": "50",
    "rate_limit_short_hours": "12",
    "rate_limit_long_count": "250",
    "rate_limit_long_days": "7",
}


class Store:
    def __init__(
        self,
        database_url: str,
        history_limit: int = 20,
        admin_telegram_ids: frozenset[int] | None = None,
    ) -> None:
        self._database_url = database_url
        self._history_limit = history_limit
        self._admin_telegram_ids = admin_telegram_ids or frozenset()
        self._ensure_schema()
        self.seed_config_defaults()
        self.backfill_users()

    def _effective_history_limit(self) -> int:
        return self._history_limit

    def set_history_limit(self, limit: int) -> None:
        self._history_limit = limit

    def _connect(self) -> psycopg.Connection:
        return psycopg.connect(self._database_url, row_factory=dict_row)

    def _ensure_schema(self) -> None:
        with self._connect() as conn:
            conn.execute(_SCHEMA_SQL)
            self._migrate_pronouns(conn)
            self._migrate_topics_languages(conn)

    def _migrate_pronouns(self, conn: psycopg.Connection) -> None:
        conn.execute(
            "ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS pronouns TEXT"
        )
        row = conn.execute(
            "SELECT value FROM app_config WHERE key = %s",
            ("pronouns_migration_v1",),
        ).fetchone()
        if row is None:
            conn.execute(
                "UPDATE user_settings SET pronouns = 'they' WHERE pronouns IS NULL"
            )
            now = datetime.now(timezone.utc)
            conn.execute(
                """
                INSERT INTO app_config (key, value, updated_at)
                VALUES (%s, %s, %s)
                ON CONFLICT(key) DO NOTHING
                """,
                ("pronouns_migration_v1", "done", now),
            )

    def _migrate_topics_languages(self, conn: psycopg.Connection) -> None:
        conn.execute(
            "ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS "
            "explanations_in_your_language BOOLEAN NOT NULL DEFAULT TRUE"
        )
        conn.execute(
            "ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS session_topic_text TEXT"
        )
        conn.execute(
            "ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS pending_action TEXT"
        )
        conn.execute(
            "ALTER TABLE user_settings ADD COLUMN IF NOT EXISTS "
            "awaiting_topic_change_opener BOOLEAN NOT NULL DEFAULT FALSE"
        )
        row = conn.execute(
            "SELECT value FROM app_config WHERE key = %s",
            ("explanations_toggle_migration_v1",),
        ).fetchone()
        if row is None:
            conn.execute(
                "UPDATE user_settings SET explanations_in_your_language = FALSE "
                "WHERE explanation_lang = 'sl'"
            )
            now = datetime.now(timezone.utc)
            conn.execute(
                """
                INSERT INTO app_config (key, value, updated_at)
                VALUES (%s, %s, %s)
                ON CONFLICT(key) DO NOTHING
                """,
                ("explanations_toggle_migration_v1", "done", now),
            )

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
                SELECT role, content, created_at FROM conversation_history
                WHERE user_id = %s
                ORDER BY id DESC
                LIMIT %s
                """,
                (user_id, self._effective_history_limit()),
            ).fetchall()
        messages = [
            HistoryMessage(
                role=row["role"],
                content=row["content"],
                created_at=row["created_at"],
            )
            for row in reversed(rows)
        ]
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
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO llm_logs
                (user_id, pass_type, model, latency_ms, input_preview, output_preview, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    pass_type,
                    model,
                    latency_ms,
                    input_preview,
                    output_preview,
                    datetime.now(timezone.utc),
                ),
            )

    def log_stt(
        self,
        *,
        user_id: int | None,
        model: str,
        audio_size: int,
        latency_ms: int,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO stt_logs (user_id, model, audio_size, latency_ms, created_at)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    model,
                    audio_size,
                    latency_ms,
                    datetime.now(timezone.utc),
                ),
            )

    def log_tts(
        self,
        *,
        user_id: int | None,
        model: str,
        text_length: int,
        latency_ms: int,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO tts_logs (user_id, model, text_length, latency_ms, created_at)
                VALUES (%s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    model,
                    text_length,
                    latency_ms,
                    datetime.now(timezone.utc),
                ),
            )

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
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO integration_errors
                (user_id, step, provider, error_type, error_message, traceback, details, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                """,
                (
                    user_id,
                    step,
                    provider,
                    error_type,
                    error_message,
                    traceback_text,
                    details,
                    datetime.now(timezone.utc),
                ),
            )

    def integration_error_stats(self, *, days: int = 7) -> list[dict]:
        since = datetime.now(timezone.utc) - timedelta(days=days)
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT step, provider, error_type, COUNT(*) AS count
                FROM integration_errors
                WHERE created_at >= %s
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
                WHERE created_at >= %s
                GROUP BY step
                ORDER BY count DESC, step ASC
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
        step_filter = ""
        if step:
            step_filter = "AND step = %s"
            params.append(step)
        with self._connect() as conn:
            total = conn.execute(
                f"""
                SELECT COUNT(*) AS count FROM integration_errors
                WHERE created_at >= %s {step_filter}
                """,
                tuple(params),
            ).fetchone()["count"]
            params.extend([limit, offset])
            rows = conn.execute(
                f"""
                SELECT id, user_id, step, provider, error_type, error_message,
                       traceback, details, created_at
                FROM integration_errors
                WHERE created_at >= %s {step_filter}
                ORDER BY created_at DESC
                LIMIT %s OFFSET %s
                """,
                tuple(params),
            ).fetchall()
            return [dict(row) for row in rows], int(total)

    def _row_to_user(self, row: dict) -> UserRecord:
        return UserRecord(
            telegram_user_id=row["telegram_user_id"],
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
        telegram_user_id: int,
        *,
        username: str | None = None,
        first_name: str | None = None,
    ) -> UserRecord:
        now = datetime.now(timezone.utc)
        is_admin = telegram_user_id in self._admin_telegram_ids
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE telegram_user_id = %s",
                (telegram_user_id,),
            ).fetchone()
            if row is None:
                conn.execute(
                    """
                    INSERT INTO users
                    (telegram_user_id, username, first_name, first_seen_at, last_seen_at, is_admin)
                    VALUES (%s, %s, %s, %s, %s, %s)
                    """,
                    (telegram_user_id, username, first_name, now, now, is_admin),
                )
            else:
                conn.execute(
                    """
                    UPDATE users SET
                        username = %s,
                        first_name = %s,
                        last_seen_at = %s,
                        is_admin = %s OR is_admin
                    WHERE telegram_user_id = %s
                    """,
                    (username, first_name, now, is_admin, telegram_user_id),
                )
            row = conn.execute(
                "SELECT * FROM users WHERE telegram_user_id = %s",
                (telegram_user_id,),
            ).fetchone()
        return self._row_to_user(row)

    def get_user(self, telegram_user_id: int) -> UserRecord | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE telegram_user_id = %s",
                (telegram_user_id,),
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
            "telegram_user_id",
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
                "WHERE CAST(u.telegram_user_id AS TEXT) LIKE %s "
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
            LEFT JOIN user_settings s ON s.user_id = u.telegram_user_id
            LEFT JOIN LATERAL (
                SELECT COUNT(*) AS cnt FROM usage_events e
                WHERE e.user_id = u.telegram_user_id
                  AND e.occurred_at > NOW() - INTERVAL '7 days'
            ) m7 ON TRUE
            LEFT JOIN LATERAL (
                SELECT COUNT(*) AS cnt FROM usage_events e
                WHERE e.user_id = u.telegram_user_id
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
        telegram_user_id: int,
        *,
        ban_status: str,
        ban_until: datetime | None = None,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE users SET ban_status = %s, ban_until = %s
                WHERE telegram_user_id = %s
                """,
                (ban_status, ban_until, telegram_user_id),
            )

    def clear_ban(self, telegram_user_id: int) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE users SET ban_status = 'none', ban_until = NULL
                WHERE telegram_user_id = %s
                """,
                (telegram_user_id,),
            )

    def insert_usage_event(self, user_id: int, event_type: UsageEventType) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO usage_events (user_id, event_type, occurred_at)
                VALUES (%s, %s, %s)
                """,
                (user_id, event_type, datetime.now(timezone.utc)),
            )

    def touch_last_message(self, user_id: int) -> None:
        now = datetime.now(timezone.utc)
        with self._connect() as conn:
            conn.execute(
                "UPDATE users SET last_message_at = %s WHERE telegram_user_id = %s",
                (now, user_id),
            )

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
                INSERT INTO users (telegram_user_id, first_seen_at, last_seen_at, is_admin)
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
                ON CONFLICT(telegram_user_id) DO NOTHING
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
                    SELECT telegram_user_id,
                           DATE(first_seen_at) AS cohort_date
                    FROM users
                    WHERE first_seen_at >= NOW() - make_interval(days => %s)
                )
                SELECT c.cohort_date,
                       COUNT(*) AS cohort_size,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.telegram_user_id
                                 AND DATE(e.occurred_at) = c.cohort_date + 1
                           )
                       ) AS d1,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.telegram_user_id
                                 AND DATE(e.occurred_at) = c.cohort_date + 7
                           )
                       ) AS d7,
                       COUNT(*) FILTER (
                           WHERE EXISTS (
                               SELECT 1 FROM usage_events e
                               WHERE e.user_id = c.telegram_user_id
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
