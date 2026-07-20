"""Add query text to learner_daily_phrases for How-to-Say debug.

Revision ID: 020_how_to_say_query
Revises: 019_operation_attempts
Create Date: 2026-07-21
"""

from typing import Sequence, Union

from alembic import op

revision: str = "020_how_to_say_query"
down_revision: Union[str, None] = "019_operation_attempts"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE learner_daily_phrases
          ADD COLUMN IF NOT EXISTS query TEXT
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_learner_daily_phrases_how_to_say
          ON learner_daily_phrases(user_id, created_at ASC)
          WHERE source = 'how_to_say'
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_learner_daily_phrases_how_to_say")
    op.execute("ALTER TABLE learner_daily_phrases DROP COLUMN IF EXISTS query")
