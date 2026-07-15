"""Add translation and examples to phrase_of_the_day.

Revision ID: 010_phrase_translation_examples
Revises: 009_allow_multiple_phrases
Create Date: 2026-07-15
"""

from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision: str = "010_phrase_translation_examples"
down_revision: Union[str, None] = "009_allow_multiple_phrases"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

def upgrade() -> None:
    op.add_column("phrase_of_the_day", sa.Column("translation", sa.Text(), nullable=True))
    op.add_column("phrase_of_the_day", sa.Column("examples", postgresql.JSONB(), nullable=True))

def downgrade() -> None:
    op.drop_column("phrase_of_the_day", "examples")
    op.drop_column("phrase_of_the_day", "translation")
