"""Add subscriptions table for multi-provider premium status.

Revision ID: 013_subscriptions
Revises: 012_merge_migration_heads
Create Date: 2026-07-17
"""

from typing import Sequence, Union

from alembic import op

revision: str = "013_subscriptions"
down_revision: Union[str, None] = "012_merge_migration_heads"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS subscriptions (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            status TEXT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (provider, provider_id)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_subscriptions_user_status
        ON subscriptions(user_id, status)
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS subscriptions")
