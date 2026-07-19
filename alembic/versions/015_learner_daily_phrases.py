"""Add per-learner Daily Phrase delivery history and feedback.

Revision ID: 015_learner_daily_phrases
Revises: 014_correction_guidance_patterns
Create Date: 2026-07-19
"""

from typing import Sequence, Union

from alembic import op

revision: str = "015_learner_daily_phrases"
down_revision: Union[str, None] = "014_correction_guidance_patterns"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS learner_daily_phrases (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            phrase_text TEXT NOT NULL,
            translation TEXT,
            examples JSONB,
            feedback TEXT CHECK (feedback IS NULL OR feedback IN ('more_like_this', 'not_for_me')),
            telegram_delivered BOOLEAN NOT NULL DEFAULT FALSE,
            local_date TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (user_id, local_date),
            UNIQUE (user_id, phrase_text)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_learner_daily_phrases_pending
        ON learner_daily_phrases(telegram_delivered)
        WHERE telegram_delivered = FALSE
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS learner_daily_phrases")
