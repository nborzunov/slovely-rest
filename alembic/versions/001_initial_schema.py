"""Initial schema for Slovely REST.

Revision ID: 001_initial
Revises:
Create Date: 2026-07-02
"""

from typing import Sequence, Union

from alembic import op

revision: str = "001_initial"
down_revision: Union[str, None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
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
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS conversation_history (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_history_user ON conversation_history(user_id, id)"
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS voice_reply_transcriptions (
            chat_id BIGINT NOT NULL,
            message_id BIGINT NOT NULL,
            text TEXT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (chat_id, message_id)
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS llm_logs (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT,
            pass_type TEXT,
            model TEXT,
            latency_ms INTEGER,
            input_preview TEXT,
            output_preview TEXT,
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS stt_logs (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT,
            model TEXT,
            audio_size INTEGER,
            latency_ms INTEGER,
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS tts_logs (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT,
            model TEXT,
            text_length INTEGER,
            latency_ms INTEGER,
            created_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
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
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS usage_events (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL,
            event_type TEXT NOT NULL,
            occurred_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_usage_events_user_time ON usage_events(user_id, occurred_at DESC)"
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS app_config (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TIMESTAMPTZ NOT NULL
        )
        """
    )
    op.execute(
        """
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
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_integration_errors_created ON integration_errors(created_at DESC)"
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_integration_errors_step_created
        ON integration_errors(step, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS voice_transcript_meta (
            chat_id BIGINT NOT NULL,
            message_id BIGINT NOT NULL,
            user_id BIGINT NOT NULL,
            transcript_text TEXT NOT NULL,
            voice_file_id TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            PRIMARY KEY (chat_id, message_id)
        )
        """
    )
    op.execute(
        """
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
        )
        """
    )
    op.execute(
        "CREATE INDEX IF NOT EXISTS idx_stt_reports_status_created ON stt_reports(status, created_at DESC)"
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS stt_reports")
    op.execute("DROP TABLE IF EXISTS voice_transcript_meta")
    op.execute("DROP TABLE IF EXISTS integration_errors")
    op.execute("DROP TABLE IF EXISTS app_config")
    op.execute("DROP TABLE IF EXISTS usage_events")
    op.execute("DROP TABLE IF EXISTS users")
    op.execute("DROP TABLE IF EXISTS tts_logs")
    op.execute("DROP TABLE IF EXISTS stt_logs")
    op.execute("DROP TABLE IF EXISTS llm_logs")
    op.execute("DROP TABLE IF EXISTS voice_reply_transcriptions")
    op.execute("DROP TABLE IF EXISTS conversation_history")
    op.execute("DROP TABLE IF EXISTS user_settings")
