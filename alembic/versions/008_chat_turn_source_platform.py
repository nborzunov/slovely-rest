"""Add source platform to durable chat turns.

Revision ID: 008_chat_turn_source_platform
Revises: 007_stt_eval
Create Date: 2026-07-15
"""

from typing import Sequence, Union

from alembic import op

revision: str = "008_chat_turn_source_platform"
down_revision: Union[str, None] = "007_stt_eval"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("ALTER TABLE chat_turns ADD COLUMN IF NOT EXISTS source_platform TEXT NOT NULL DEFAULT 'telegram'")
    op.execute("ALTER TABLE chat_turns ADD CONSTRAINT chat_turns_source_platform_check CHECK (source_platform IN ('telegram', 'web'))")


def downgrade() -> None:
    op.execute("ALTER TABLE chat_turns DROP CONSTRAINT IF EXISTS chat_turns_source_platform_check")
    op.execute("ALTER TABLE chat_turns DROP COLUMN IF EXISTS source_platform")
