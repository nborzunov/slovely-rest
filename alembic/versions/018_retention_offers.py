"""Add Retention Offer issuance and redemption records.

Revision ID: 018_retention_offers
Revises: 017_learner_memory_milestones
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "018_retention_offers"
down_revision: Union[str, None] = "017_learner_memory_milestones"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS retention_offers (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            trigger TEXT NOT NULL,
            discount_percent INTEGER NOT NULL,
            eligible_until TIMESTAMPTZ NOT NULL,
            exposed_at TIMESTAMPTZ,
            redeemed_at TIMESTAMPTZ,
            provider_offer_id TEXT,
            status TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_retention_offers_user_status
          ON retention_offers(user_id, status)
        """
    )
    op.execute(
        """
        CREATE UNIQUE INDEX IF NOT EXISTS uq_retention_offers_one_redemption
          ON retention_offers(user_id)
          WHERE redeemed_at IS NOT NULL
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS retention_offers")
