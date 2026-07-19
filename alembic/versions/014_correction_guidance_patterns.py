"""Add correction guidance flags and Correction Pattern occurrence tracking.

Revision ID: 014_correction_guidance_patterns
Revises: 013_subscriptions
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "014_correction_guidance_patterns"
down_revision: Union[str, None] = "013_subscriptions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE user_settings
          ADD COLUMN IF NOT EXISTS correct_guidance_shown BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS repeat_tip_guidance_shown BOOLEAN NOT NULL DEFAULT FALSE,
          ADD COLUMN IF NOT EXISTS practice_turn_count INTEGER NOT NULL DEFAULT 0,
          ADD COLUMN IF NOT EXISTS last_encouragement_turn INTEGER NOT NULL DEFAULT 0
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS learner_pattern_occurrences (
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            pattern_key TEXT NOT NULL,
            kind TEXT NOT NULL,
            occurrence_count INTEGER NOT NULL DEFAULT 0,
            first_explanation TEXT,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            PRIMARY KEY (user_id, pattern_key, kind)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_learner_pattern_user
          ON learner_pattern_occurrences(user_id)
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS learner_pattern_occurrences")
    op.execute(
        """
        ALTER TABLE user_settings
          DROP COLUMN IF EXISTS correct_guidance_shown,
          DROP COLUMN IF EXISTS repeat_tip_guidance_shown,
          DROP COLUMN IF EXISTS practice_turn_count,
          DROP COLUMN IF EXISTS last_encouragement_turn
        """
    )
