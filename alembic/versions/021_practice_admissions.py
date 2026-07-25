"""Add active practice admission guard.

Revision ID: 021_practice_admissions
Revises: 020_how_to_say_query
Create Date: 2026-07-25
"""

from typing import Sequence, Union

from alembic import op

revision: str = "021_practice_admissions"
down_revision: Union[str, None] = "020_how_to_say_query"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS practice_admissions (
          user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
          acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_practice_admissions_acquired_at
          ON practice_admissions(acquired_at)
        """
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS idx_practice_admissions_acquired_at")
    op.execute("DROP TABLE IF EXISTS practice_admissions")
