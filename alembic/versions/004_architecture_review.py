"""Architecture review admission and rollup schema.

Revision ID: 004_architecture_review
Revises: 003_observability_rollout
Create Date: 2026-07-08
"""

from typing import Sequence, Union

from alembic import op

revision: str = "004_architecture_review"
down_revision: Union[str, None] = "003_observability_rollout"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS practice_turns (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(telegram_user_id) ON DELETE CASCADE,
            request_id TEXT,
            idempotency_key TEXT NOT NULL,
            input_source TEXT NOT NULL,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL,
            denial_reason TEXT,
            reset_at TIMESTAMPTZ,
            limit_window TEXT,
            usage_event_id BIGINT REFERENCES usage_events(id) ON DELETE SET NULL,
            latency_ms INTEGER,
            correction_succeeded BOOLEAN,
            tts_succeeded BOOLEAN,
            error_type TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            completed_at TIMESTAMPTZ,
            UNIQUE (user_id, idempotency_key),
            CONSTRAINT ck_practice_turns_status
                CHECK (status IN ('admitted', 'completed', 'failed', 'degraded', 'refunded', 'denied'))
        )
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_practice_turns_request_id
        ON practice_turns(request_id)
        WHERE request_id IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_turns_user_created
        ON practice_turns(user_id, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_turns_status_created
        ON practice_turns(status, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS analytics_rollups (
            id BIGSERIAL PRIMARY KEY,
            metric_key TEXT NOT NULL,
            window_start TIMESTAMPTZ NOT NULL,
            window_end TIMESTAMPTZ NOT NULL,
            dimensions JSONB NOT NULL DEFAULT '{}'::jsonb,
            value NUMERIC NOT NULL DEFAULT 0,
            computed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (metric_key, window_start, window_end, dimensions)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_rollups_metric_window
        ON analytics_rollups(metric_key, window_start, window_end)
        """
    )
    op.execute(
        """
        INSERT INTO app_config_metadata
            (key, label, description, group_name, value_type, validation, default_value,
             default_source, admin_editable, is_secret, is_static_wiring,
             live_update_behavior, display_order)
        VALUES
            ('llm_timeout_seconds', 'LLM timeout seconds', 'Maximum wall time for a language-model request before returning a bounded failure.', 'llm', 'float', '{"min": 1, "max": 300}'::jsonb, '45', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 270),
            ('stt_timeout_seconds', 'STT timeout seconds', 'Maximum wall time for speech transcription before returning a bounded failure.', 'speech', 'float', '{"min": 1, "max": 300}'::jsonb, '45', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 440),
            ('tts_timeout_seconds', 'TTS timeout seconds', 'Maximum wall time for speech synthesis before falling back to text.', 'speech', 'float', '{"min": 1, "max": 300}'::jsonb, '30', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 530),
            ('max_message_chars', 'Max message characters', 'Maximum accepted practice message length.', 'safety', 'integer', '{"min": 1, "max": 20000}'::jsonb, '4000', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 600),
            ('max_voice_bytes', 'Max voice bytes', 'Maximum accepted voice upload size before transcription.', 'safety', 'integer', '{"min": 1024}'::jsonb, '20000000', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 610),
            ('max_transcript_chars', 'Max transcript characters', 'Maximum accepted transcript length from STT.', 'safety', 'integer', '{"min": 1, "max": 20000}'::jsonb, '4000', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 620),
            ('max_reply_audio_bytes', 'Max reply audio bytes', 'Maximum voice reply payload size before returning text-only fallback.', 'safety', 'integer', '{"min": 1024}'::jsonb, '4000000', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 630)
        ON CONFLICT (key) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS analytics_rollups")
    op.execute("DROP TABLE IF EXISTS practice_turns")
