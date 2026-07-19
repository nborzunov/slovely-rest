"""Allow How-to-Say phrases in learner phrase history without blocking Daily Phrases.

Revision ID: 016_how_to_say_phrase_source
Revises: 015_learner_daily_phrases
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "016_how_to_say_phrase_source"
down_revision: Union[str, None] = "015_learner_daily_phrases"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE learner_daily_phrases
          ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'daily'
        """
    )
    op.execute(
        """
        ALTER TABLE learner_daily_phrases
          DROP CONSTRAINT IF EXISTS learner_daily_phrases_user_id_local_date_key
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS idx_learner_daily_phrases_one_per_day
          ON learner_daily_phrases(user_id, local_date)
          WHERE source = 'daily'
        """
    )
    op.execute(
        """
        DO $$
        BEGIN
          IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
            WHERE conname = 'ck_learner_daily_phrases_source'
          ) THEN
            ALTER TABLE learner_daily_phrases
              ADD CONSTRAINT ck_learner_daily_phrases_source
              CHECK (source IN ('daily', 'how_to_say'));
          END IF;
        END $$;
        """
    )


def downgrade() -> None:
    op.execute("ALTER TABLE learner_daily_phrases DROP CONSTRAINT IF EXISTS ck_learner_daily_phrases_source")
    op.execute("DROP INDEX IF EXISTS idx_learner_daily_phrases_one_per_day")
    op.execute(
        """
        ALTER TABLE learner_daily_phrases
          ADD CONSTRAINT learner_daily_phrases_user_id_local_date_key
          UNIQUE (user_id, local_date)
        """
    )
    op.execute("ALTER TABLE learner_daily_phrases DROP COLUMN IF EXISTS source")
