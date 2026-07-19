"""Add Learner Memory document and celebrated Practice Milestone tracking.

Revision ID: 017_learner_memory_milestones
Revises: 016_lifecycle_messaging, 016_how_to_say_phrase_source
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "017_learner_memory_milestones"
down_revision: Union[str, Sequence[str], None] = (
    "016_lifecycle_messaging",
    "016_how_to_say_phrase_source",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        ALTER TABLE user_settings
          ADD COLUMN IF NOT EXISTS learner_memory JSONB NOT NULL DEFAULT '{}'::jsonb,
          ADD COLUMN IF NOT EXISTS celebrated_milestones JSONB NOT NULL DEFAULT '[]'::jsonb
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE user_settings
          DROP COLUMN IF EXISTS learner_memory,
          DROP COLUMN IF EXISTS celebrated_milestones
        """
    )
