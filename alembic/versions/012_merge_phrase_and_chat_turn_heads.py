"""Merge phrase-of-the-day and chat-turn-source migration branches.

Revision ID: 012_merge_migration_heads
Revises: 011_phrase_date_sent_timestamp, 008_chat_turn_source_platform
"""

from typing import Sequence, Union


revision: str = "012_merge_migration_heads"
down_revision: Union[str, Sequence[str], None] = (
    "011_phrase_date_sent_timestamp",
    "008_chat_turn_source_platform",
)
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
