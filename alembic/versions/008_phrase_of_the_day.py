"""Create phrase_of_the_day table.

Revision ID: 008_phrase_of_the_day
Revises: 007_stt_eval
Create Date: 2026-07-15
"""

from typing import Sequence, Union

from alembic import op

revision: str = "008_phrase_of_the_day"
down_revision: Union[str, None] = "007_stt_eval"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS phrase_of_the_day (
            id BIGSERIAL PRIMARY KEY,
            phrase_text TEXT NOT NULL,
            date_sent DATE NOT NULL UNIQUE,
            useful_count INT NOT NULL DEFAULT 0,
            not_useful_count INT NOT NULL DEFAULT 0,
            telegram_broadcasted BOOLEAN NOT NULL DEFAULT FALSE
        )
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS phrase_of_the_day")
