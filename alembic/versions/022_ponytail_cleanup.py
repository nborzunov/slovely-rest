"""Collapse growth tooling and legacy history surfaces.

Revision ID: 022_ponytail_cleanup
Revises: 021_practice_admissions
Create Date: 2026-07-25
"""

from typing import Sequence, Union

from alembic import op

revision: str = "022_ponytail_cleanup"
down_revision: Union[str, None] = "021_practice_admissions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE user_settings
          DROP COLUMN IF EXISTS corrections,
          DROP COLUMN IF EXISTS corrections_explicit
        """
    )
    op.execute(
        """
        ALTER TABLE analytics_events
          DROP COLUMN IF EXISTS feature_key,
          DROP COLUMN IF EXISTS experiment_key,
          DROP COLUMN IF EXISTS variant_key,
          DROP COLUMN IF EXISTS assignment_id
        """
    )
    op.execute(
        """
        ALTER TABLE feature_flags
          DROP COLUMN IF EXISTS targeting_rules,
          DROP COLUMN IF EXISTS default_variant_key,
          DROP COLUMN IF EXISTS owner,
          DROP COLUMN IF EXISTS assignment_salt,
          DROP COLUMN IF EXISTS archived_at
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF to_regclass('public.conversation_history') IS NOT NULL THEN
            INSERT INTO chat_turns (user_id, input_source, source_platform, user_content, ai_reply_text, correction, has_audio, created_at)
            SELECT user_id,
                   'text',
                   'telegram',
                   CASE WHEN role = 'user' THEN content ELSE '' END,
                   CASE WHEN role = 'assistant' THEN content ELSE '' END,
                   NULL::jsonb,
                   FALSE,
                   created_at
              FROM conversation_history
             WHERE content <> '';
          END IF;
        END $$;
        """
    )
    for table in (
        "experiment_metrics",
        "experiment_status_history",
        "experiment_exposures",
        "experiment_assignments",
        "experiment_variants",
        "experiments",
        "feature_flag_status_history",
        "feature_exposures",
        "feature_assignments",
        "feature_flag_overrides",
        "feature_flag_variants",
        "practice_replay_summaries",
        "retention_run_history",
        "tts_logs",
        "llm_logs",
        "conversation_history",
    ):
        op.execute(f"DROP TABLE IF EXISTS {table} CASCADE")
    op.execute(
        """
        DELETE FROM retention_policies
         WHERE category IN ('conversation_history', 'practice_replay_summaries')
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE user_settings
          ADD COLUMN IF NOT EXISTS corrections TEXT,
          ADD COLUMN IF NOT EXISTS corrections_explicit BOOLEAN NOT NULL DEFAULT FALSE
        """
    )
    op.execute(
        """
        ALTER TABLE analytics_events
          ADD COLUMN IF NOT EXISTS feature_key TEXT,
          ADD COLUMN IF NOT EXISTS experiment_key TEXT,
          ADD COLUMN IF NOT EXISTS variant_key TEXT,
          ADD COLUMN IF NOT EXISTS assignment_id BIGINT
        """
    )
    op.execute(
        """
        ALTER TABLE feature_flags
          ADD COLUMN IF NOT EXISTS targeting_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
          ADD COLUMN IF NOT EXISTS default_variant_key TEXT,
          ADD COLUMN IF NOT EXISTS owner TEXT NOT NULL DEFAULT 'product',
          ADD COLUMN IF NOT EXISTS assignment_salt TEXT NOT NULL DEFAULT 'default',
          ADD COLUMN IF NOT EXISTS archived_at TIMESTAMPTZ
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS conversation_history (
          id BIGSERIAL PRIMARY KEY,
          user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          role TEXT NOT NULL,
          content TEXT NOT NULL,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_history_user
          ON conversation_history(user_id, id)
        """
    )
    op.execute(
        """
        INSERT INTO retention_policies (category, sensitivity, retention_days, purge_action, enabled, updated_at)
        VALUES ('conversation_history', 'sensitive_text', 30, 'delete', TRUE, NOW())
        ON CONFLICT (category) DO NOTHING
        """
    )
