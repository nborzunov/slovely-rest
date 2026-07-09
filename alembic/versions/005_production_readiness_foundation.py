"""Production readiness correlation, replay, and retention schema.

Revision ID: 005_prod_readiness
Revises: 004_architecture_review
Create Date: 2026-07-09
"""

from typing import Sequence, Union

from alembic import op

revision: str = "005_prod_readiness"
down_revision: Union[str, None] = "004_architecture_review"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    for table in ("usage_events", "analytics_events"):
        op.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS practice_turn_id BIGINT")
        op.execute(
            f"""
            CREATE INDEX IF NOT EXISTS idx_{table}_practice_turn
            ON {table}(practice_turn_id)
            WHERE practice_turn_id IS NOT NULL
            """
        )

    op.execute("ALTER TABLE usage_events ADD COLUMN IF NOT EXISTS request_id TEXT")
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_usage_events_request
        ON usage_events(request_id)
        WHERE request_id IS NOT NULL
        """
    )

    for table in ("llm_logs", "stt_logs", "tts_logs", "integration_errors"):
        op.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS request_id TEXT")
        op.execute(f"ALTER TABLE {table} ADD COLUMN IF NOT EXISTS practice_turn_id BIGINT")
        op.execute(
            f"""
            CREATE INDEX IF NOT EXISTS idx_{table}_request
            ON {table}(request_id)
            WHERE request_id IS NOT NULL
            """
        )
        op.execute(
            f"""
            CREATE INDEX IF NOT EXISTS idx_{table}_practice_turn
            ON {table}(practice_turn_id)
            WHERE practice_turn_id IS NOT NULL
            """
        )

    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_audit_log_request
        ON audit_log(request_id)
        WHERE request_id IS NOT NULL
        """
    )
    op.execute("ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS practice_turn_id BIGINT")
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_audit_log_practice_turn
        ON audit_log(practice_turn_id)
        WHERE practice_turn_id IS NOT NULL
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS practice_replay_summaries (
            id BIGSERIAL PRIMARY KEY,
            practice_turn_id BIGINT NOT NULL REFERENCES practice_turns(id) ON DELETE CASCADE,
            request_id TEXT NOT NULL,
            user_id BIGINT NOT NULL REFERENCES users(telegram_user_id) ON DELETE CASCADE,
            status TEXT NOT NULL,
            reply_text TEXT,
            safe_fallback_text TEXT,
            correction_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
            tts_degradation_state TEXT,
            audio_reference TEXT,
            timings JSONB NOT NULL DEFAULT '{}'::jsonb,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            retained_until TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (practice_turn_id),
            CONSTRAINT ck_replay_summary_audio_reference_bounded
                CHECK (audio_reference IS NULL OR octet_length(audio_reference) <= 2048)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_replay_summaries_request
        ON practice_replay_summaries(request_id)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_replay_summaries_user_retained
        ON practice_replay_summaries(user_id, retained_until)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_replay_summaries_retained
        ON practice_replay_summaries(retained_until)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS retention_policies (
            category TEXT PRIMARY KEY,
            sensitivity TEXT NOT NULL,
            retention_days INTEGER NOT NULL,
            purge_action TEXT NOT NULL DEFAULT 'delete',
            enabled BOOLEAN NOT NULL DEFAULT TRUE,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_retention_policies_days CHECK (retention_days >= 0),
            CONSTRAINT ck_retention_policies_action CHECK (purge_action IN ('delete', 'redact'))
        )
        """
    )
    op.execute(
        """
        INSERT INTO retention_policies
            (category, sensitivity, retention_days, purge_action)
        VALUES
            ('conversation_history', 'sensitive_text', 30, 'delete'),
            ('llm_previews', 'sensitive_provider_preview', 14, 'redact'),
            ('stt_transcripts', 'sensitive_transcript', 14, 'delete'),
            ('tts_transcript_cache', 'sensitive_transcript', 7, 'delete'),
            ('stt_reports', 'sensitive_transcript', 30, 'redact'),
            ('raw_analytics_events', 'internal_telemetry', 180, 'delete'),
            ('integration_errors', 'internal_telemetry', 90, 'redact'),
            ('provider_logs', 'internal_provider_log', 30, 'redact'),
            ('practice_replay_summaries', 'sensitive_text', 7, 'delete')
        ON CONFLICT (category) DO NOTHING
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS retention_run_history (
            id BIGSERIAL PRIMARY KEY,
            job_type TEXT NOT NULL,
            category TEXT NOT NULL,
            status TEXT NOT NULL,
            started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            completed_at TIMESTAMPTZ,
            rows_affected BIGINT NOT NULL DEFAULT 0,
            error_summary TEXT,
            policy_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
            CONSTRAINT ck_retention_run_history_status
                CHECK (status IN ('running', 'succeeded', 'failed', 'skipped'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_retention_run_history_category_time
        ON retention_run_history(category, started_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_retention_run_history_status_time
        ON retention_run_history(status, started_at DESC)
        """
    )

    op.execute(
        """
        ALTER TABLE analytics_rollups
        ADD COLUMN IF NOT EXISTS source_window_start TIMESTAMPTZ
        """
    )
    op.execute(
        """
        ALTER TABLE analytics_rollups
        ADD COLUMN IF NOT EXISTS source_window_end TIMESTAMPTZ
        """
    )
    op.execute(
        """
        ALTER TABLE analytics_rollups
        ADD COLUMN IF NOT EXISTS rebuild_status TEXT NOT NULL DEFAULT 'complete'
        """
    )
    op.execute(
        """
        ALTER TABLE analytics_rollups
        ADD COLUMN IF NOT EXISTS rows_scanned BIGINT NOT NULL DEFAULT 0
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_rollups_freshness
        ON analytics_rollups(metric_key, computed_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS analytics_rollup_runs (
            id BIGSERIAL PRIMARY KEY,
            metric_key TEXT NOT NULL,
            window_start TIMESTAMPTZ NOT NULL,
            window_end TIMESTAMPTZ NOT NULL,
            source_window_start TIMESTAMPTZ,
            source_window_end TIMESTAMPTZ,
            status TEXT NOT NULL,
            started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            completed_at TIMESTAMPTZ,
            rows_scanned BIGINT NOT NULL DEFAULT 0,
            rows_written BIGINT NOT NULL DEFAULT 0,
            error_summary TEXT,
            UNIQUE (metric_key, window_start, window_end),
            CONSTRAINT ck_analytics_rollup_runs_status
                CHECK (status IN ('running', 'succeeded', 'failed', 'skipped'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_rollup_runs_status_time
        ON analytics_rollup_runs(status, started_at DESC)
        """
    )

    op.execute(
        """
        INSERT INTO app_config_metadata
            (key, label, description, group_name, value_type, validation, default_value,
             default_source, admin_editable, is_secret, is_static_wiring,
             live_update_behavior, display_order)
        VALUES
            ('practice_turn_max_budget_ms', 'Practice turn max budget ms', 'Maximum composed wall-clock budget for one user-facing practice turn.', 'safety', 'integer', '{"min": 1000, "max": 120000}'::jsonb, '45000', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 640),
            ('practice_turn_min_fallback_budget_ms', 'Practice fallback minimum budget ms', 'Minimum remaining budget required before starting fallback provider work.', 'safety', 'integer', '{"min": 0, "max": 60000}'::jsonb, '2500', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 650),
            ('practice_turn_min_tts_budget_ms', 'Practice TTS minimum budget ms', 'Minimum remaining budget required before starting voice synthesis.', 'safety', 'integer', '{"min": 0, "max": 60000}'::jsonb, '2500', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 660)
        ON CONFLICT (key) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS analytics_rollup_runs")
    op.execute("DROP TABLE IF EXISTS retention_run_history")
    op.execute("DROP TABLE IF EXISTS retention_policies")
    op.execute("DROP TABLE IF EXISTS practice_replay_summaries")

    for column in ("source_window_start", "source_window_end", "rebuild_status", "rows_scanned"):
        op.execute(f"ALTER TABLE analytics_rollups DROP COLUMN IF EXISTS {column}")

    for table in ("usage_events", "analytics_events"):
        op.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS practice_turn_id")
    op.execute("ALTER TABLE usage_events DROP COLUMN IF EXISTS request_id")

    for table in ("llm_logs", "stt_logs", "tts_logs", "integration_errors"):
        op.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS practice_turn_id")
        op.execute(f"ALTER TABLE {table} DROP COLUMN IF EXISTS request_id")

    op.execute("ALTER TABLE audit_log DROP COLUMN IF EXISTS practice_turn_id")
