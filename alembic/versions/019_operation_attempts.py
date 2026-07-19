"""Add operation_attempts for Tracked Operation reliability.

Revision ID: 019_operation_attempts
Revises: 018_retention_offers
Create Date: 2026-07-20
"""

from typing import Sequence, Union

from alembic import op

revision: str = "019_operation_attempts"
down_revision: Union[str, None] = "018_retention_offers"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS operation_attempts (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
            operation TEXT NOT NULL,
            status TEXT NOT NULL,
            error_message TEXT,
            details JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_operation_attempts_operation_created
        ON operation_attempts(operation, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_operation_attempts_failures
        ON operation_attempts(operation, created_at DESC)
        WHERE status = 'fail'
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS operation_attempts")
