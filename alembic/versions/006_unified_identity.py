"""Unified identity: rename telegram_user_id to id, add user_identities and chat_turns.

Revision ID: 006_unified_identity
Revises: 005_prod_readiness
Create Date: 2026-07-09
"""

from typing import Sequence, Union

from alembic import op

revision: str = "006_unified_identity"
down_revision: Union[str, None] = "005_prod_readiness"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # 1. Drop old foreign key constraints
    op.execute("ALTER TABLE practice_turns DROP CONSTRAINT IF EXISTS practice_turns_user_id_fkey")
    op.execute("ALTER TABLE practice_replay_summaries DROP CONSTRAINT IF EXISTS practice_replay_summaries_user_id_fkey")

    # 2. Rename PK column in users
    op.execute("ALTER TABLE users RENAME COLUMN telegram_user_id TO id")

    # 3. Create sequence and make users.id auto-incrementing
    op.execute("CREATE SEQUENCE IF NOT EXISTS users_id_seq")
    op.execute("ALTER TABLE users ALTER COLUMN id SET DEFAULT nextval('users_id_seq')")
    op.execute("ALTER SEQUENCE users_id_seq OWNED BY users.id")
    op.execute("SELECT setval('users_id_seq', COALESCE((SELECT MAX(id) FROM users), 1))")

    # 4. Create user_identities table
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS user_identities (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            provider TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            provider_meta JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (provider, provider_id)
        )
        """
    )

    # 5. Create chat_turns table
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS chat_turns (
            id BIGSERIAL PRIMARY KEY,
            user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            input_source TEXT NOT NULL,
            user_content TEXT NOT NULL,
            ai_reply_text TEXT NOT NULL,
            correction JSONB,
            has_audio BOOLEAN NOT NULL DEFAULT FALSE,
            practice_turn_id BIGINT REFERENCES practice_turns(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_chat_turns_user_created
        ON chat_turns(user_id, created_at DESC)
        """
    )

    # 6. Backfill existing telegram users
    op.execute(
        """
        INSERT INTO user_identities (user_id, provider, provider_id)
        SELECT id, 'telegram', CAST(id AS TEXT) FROM users
        ON CONFLICT (provider, provider_id) DO NOTHING
        """
    )

    # 7. Insert retention policy
    op.execute(
        """
        INSERT INTO retention_policies (category, sensitivity, retention_days, purge_action)
        VALUES ('chat_turns', 'sensitive_text', 90, 'delete')
        ON CONFLICT (category) DO NOTHING
        """
    )

    # 8. Recreate foreign key constraints referencing users(id)
    op.execute(
        """
        ALTER TABLE practice_turns
        ADD CONSTRAINT practice_turns_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        """
    )
    op.execute(
        """
        ALTER TABLE practice_replay_summaries
        ADD CONSTRAINT practice_replay_summaries_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
        """
    )


def downgrade() -> None:
    # 1. Drop new constraints pointing to users(id)
    op.execute("ALTER TABLE practice_turns DROP CONSTRAINT IF EXISTS practice_turns_user_id_fkey")
    op.execute("ALTER TABLE practice_replay_summaries DROP CONSTRAINT IF EXISTS practice_replay_summaries_user_id_fkey")

    # 2. Drop new tables and policy
    op.execute("DROP TABLE IF EXISTS chat_turns")
    op.execute("DROP TABLE IF EXISTS user_identities")
    op.execute("DELETE FROM retention_policies WHERE category = 'chat_turns'")

    # 3. Remove sequence and default from users.id
    op.execute("ALTER TABLE users ALTER COLUMN id DROP DEFAULT")
    op.execute("DROP SEQUENCE IF EXISTS users_id_seq")

    # 4. Rename PK column back
    op.execute("ALTER TABLE users RENAME COLUMN id TO telegram_user_id")

    # 5. Recreate old foreign key constraints pointing to users(telegram_user_id)
    op.execute(
        """
        ALTER TABLE practice_turns
        ADD CONSTRAINT practice_turns_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE
        """
    )
    op.execute(
        """
        ALTER TABLE practice_replay_summaries
        ADD CONSTRAINT practice_replay_summaries_user_id_fkey
        FOREIGN KEY (user_id) REFERENCES users(telegram_user_id) ON DELETE CASCADE
        """
    )
