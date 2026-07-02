"""One-time data backfills from legacy inline migrations.

Revision ID: 002_data_backfills
Revises: 001_initial
Create Date: 2026-07-02
"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "002_data_backfills"
down_revision: Union[str, None] = "001_initial"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    conn = op.get_bind()
    if (
        conn.execute(
            sa.text("SELECT 1 FROM app_config WHERE key = 'pronouns_migration_v1'")
        ).fetchone()
        is None
    ):
        conn.execute(
            sa.text(
                "UPDATE user_settings SET pronouns = 'they' WHERE pronouns IS NULL"
            )
        )
        conn.execute(
            sa.text(
                """
                INSERT INTO app_config (key, value, updated_at)
                VALUES ('pronouns_migration_v1', 'done', NOW())
                """
            )
        )
    if (
        conn.execute(
            sa.text(
                "SELECT 1 FROM app_config WHERE key = 'explanations_toggle_migration_v1'"
            )
        ).fetchone()
        is None
    ):
        conn.execute(
            sa.text(
                """
                UPDATE user_settings SET explanations_in_your_language = FALSE
                WHERE explanation_lang = 'sl'
                """
            )
        )
        conn.execute(
            sa.text(
                """
                INSERT INTO app_config (key, value, updated_at)
                VALUES ('explanations_toggle_migration_v1', 'done', NOW())
                """
            )
        )


def downgrade() -> None:
    op.execute(
        "DELETE FROM app_config WHERE key IN "
        "('pronouns_migration_v1', 'explanations_toggle_migration_v1')"
    )
