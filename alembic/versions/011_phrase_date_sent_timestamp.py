"""Change date_sent to timestamp.

Revision ID: 011_phrase_date_sent_timestamp
Revises: 010_phrase_translation_examples
Create Date: 2026-07-15
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = "011_phrase_date_sent_timestamp"
down_revision: Union[str, None] = "010_phrase_translation_examples"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column(
        "phrase_of_the_day",
        "date_sent",
        type_=sa.DateTime(timezone=True),
        existing_type=sa.Date(),
        postgresql_using="date_sent::timestamp with time zone"
    )

def downgrade() -> None:
    op.alter_column(
        "phrase_of_the_day",
        "date_sent",
        type_=sa.Date(),
        existing_type=sa.DateTime(timezone=True),
        postgresql_using="date_sent::date"
    )
