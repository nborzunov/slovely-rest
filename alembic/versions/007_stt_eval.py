"""Create stt_eval_runs and stt_eval_items tables.

Revision ID: 007_stt_eval
Revises: 006_unified_identity
Create Date: 2026-07-12
"""

from typing import Sequence, Union

from alembic import op

revision: str = "007_stt_eval"
down_revision: Union[str, None] = "006_unified_identity"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS stt_eval_runs (
            id BIGSERIAL PRIMARY KEY,
            status TEXT NOT NULL,
            created_at TIMESTAMPTZ NOT NULL,
            completed_at TIMESTAMPTZ
        )
        """
    )
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS stt_eval_items (
            id BIGSERIAL PRIMARY KEY,
            run_id BIGINT NOT NULL REFERENCES stt_eval_runs(id) ON DELETE CASCADE,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            audio_file TEXT NOT NULL,
            ground_truth TEXT NOT NULL,
            transcription TEXT,
            raw_response JSONB,
            latency_ms INT,
            error_message TEXT,
            status TEXT NOT NULL,
            wer FLOAT,
            cer FLOAT,
            semantic_score INT
        )
        """
    )
    op.execute("CREATE INDEX IF NOT EXISTS idx_stt_eval_items_run_id ON stt_eval_items(run_id)")


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS stt_eval_items")
    op.execute("DROP TABLE IF EXISTS stt_eval_runs")
