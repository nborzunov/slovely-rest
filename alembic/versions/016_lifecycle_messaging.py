"""Add Inactivity Episode lifecycle state and proactive outreach packages.

Revision ID: 016_lifecycle_messaging
Revises: 015_learner_daily_phrases
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "016_lifecycle_messaging"
down_revision: Union[str, None] = "015_learner_daily_phrases"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS learner_lifecycle_state (
            user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            day3_cooldown_until TIMESTAMPTZ,
            day7_cooldown_until TIMESTAMPTZ,
            day1_sent BOOLEAN NOT NULL DEFAULT FALSE,
            day2_sent BOOLEAN NOT NULL DEFAULT FALSE,
            day3_sent BOOLEAN NOT NULL DEFAULT FALSE,
            day7_sent BOOLEAN NOT NULL DEFAULT FALSE,
            day30_sent BOOLEAN NOT NULL DEFAULT FALSE,
            last_practice_at TIMESTAMPTZ,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS lifecycle_outreach_packages (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            local_date TEXT NOT NULL,
            prompt_type TEXT NOT NULL,
            package_type TEXT NOT NULL,
            bubbles JSONB NOT NULL,
            ignore_stale_chat_topics BOOLEAN NOT NULL DEFAULT FALSE,
            telegram_delivered BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (user_id, local_date)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_lifecycle_packages_pending
        ON lifecycle_outreach_packages(telegram_delivered)
        WHERE telegram_delivered = FALSE
        """
    )
    op.execute(
        """
        INSERT INTO feature_flags (
          key, name, description, enabled, rollout_percentage, targeting_rules,
          owner, assignment_salt, created_at, updated_at
        )
        VALUES (
          'lifecycle_messaging',
          'Lifecycle messaging treatment',
          '90% treatment receives Day 1/2/3/7/30 packages; 10% holdout keeps Daily Phrase-only behavior.',
          TRUE,
          90,
          '{}'::jsonb,
          'product',
          'lifecycle_messaging_v1',
          NOW(),
          NOW()
        )
        ON CONFLICT (key) DO UPDATE SET
          enabled = EXCLUDED.enabled,
          rollout_percentage = EXCLUDED.rollout_percentage,
          description = EXCLUDED.description,
          updated_at = NOW()
        """
    )


def downgrade() -> None:
    op.execute("DELETE FROM feature_flags WHERE key = 'lifecycle_messaging'")
    op.execute("DROP TABLE IF EXISTS lifecycle_outreach_packages")
    op.execute("DROP TABLE IF EXISTS learner_lifecycle_state")
