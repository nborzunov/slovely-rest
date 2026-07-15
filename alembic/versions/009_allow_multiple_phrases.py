"""Allow multiple phrases per day.

Revision ID: 009_allow_multiple_phrases
Revises: 008_phrase_of_the_day
Create Date: 2026-07-15
"""

from typing import Sequence, Union

from alembic import op

revision: str = "009_allow_multiple_phrases"
down_revision: Union[str, None] = "008_phrase_of_the_day"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

def upgrade() -> None:
    op.execute("ALTER TABLE phrase_of_the_day DROP CONSTRAINT IF EXISTS phrase_of_the_day_date_sent_key")

def downgrade() -> None:
    op.execute("ALTER TABLE phrase_of_the_day ADD CONSTRAINT phrase_of_the_day_date_sent_key UNIQUE (date_sent)")
