from __future__ import annotations

import psycopg

from chatty_rest.core.store import Store
from chatty_rest.db.migrate import upgrade_head


def test_alembic_upgrade_idempotent(database_url: str) -> None:
    upgrade_head(database_url)
    upgrade_head(database_url)
    with psycopg.connect(database_url) as conn:
        row = conn.execute(
            "SELECT version_num FROM alembic_version"
        ).fetchone()
    assert row is not None
    assert row[0] == "002_data_backfills"


def test_voice_transcription_round_trip(store: Store) -> None:
    store.put_voice_transcription(10, 99, "Živjo", ttl_seconds=3600)
    assert store.get_voice_transcription(10, 99) == "Živjo"


def test_voice_transcription_expires(store: Store) -> None:
    store.put_voice_transcription(10, 100, "Old", ttl_seconds=-1)
    assert store.get_voice_transcription(10, 100) is None


def test_stt_report_duplicate_by_message(store: Store) -> None:
    store.insert_stt_report(
        user_id=1,
        chat_id=5,
        message_id=7,
        transcript_text="Kako si",
        voice_file_id="file-1",
    )
    again = store.get_stt_report_by_message(5, 7)
    assert again is not None
    assert again["status"] == "pending"
