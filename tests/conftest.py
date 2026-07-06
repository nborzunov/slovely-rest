from __future__ import annotations

import os
from pathlib import Path

import psycopg
import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings, _normalize_database_url
from chatty_rest.core.store import Store

DEFAULT_TEST_DATABASE_URL = "postgresql://chatty:chatty@localhost:5432/chatty"

_TRUNCATE_SQL = """
TRUNCATE TABLE
    usage_events,
    app_config,
    users,
    user_settings,
    conversation_history,
    voice_reply_transcriptions,
    llm_logs,
    stt_logs,
    tts_logs,
    integration_errors,
    voice_transcript_meta,
    stt_reports
RESTART IDENTITY
"""


@pytest.fixture(scope="session")
def database_url() -> str:
    url = _normalize_database_url(
        os.getenv("DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    try:
        with psycopg.connect(url):
            pass
    except Exception as exc:
        pytest.skip(f"PostgreSQL not available at {url}: {exc}")
    from chatty_rest.db.migrate import upgrade_head

    upgrade_head(url)
    return url


@pytest.fixture
def store(database_url: str) -> Store:
    instance = Store(database_url, pool_min_size=1, pool_max_size=4)
    with instance._connect() as conn:
        conn.execute(_TRUNCATE_SQL)
    yield instance
    with instance._connect() as conn:
        conn.execute(_TRUNCATE_SQL)
    instance.close()


@pytest.fixture
def settings(database_url: str) -> Settings:
    root = Path(__file__).resolve().parents[1]
    return Settings(
        openai_api_key="y",
        openai_model="gpt-4o",
        openai_correction_model="gpt-4o",
        openai_conversation_model="gpt-4o-mini",
        gemini_api_key="g",
        gemini_model="gemini-2.5-pro",
        gemini_correction_model="gemini-2.5-pro",
        gemini_conversation_model="gemini-2.5-flash",
        llm_provider="openai",
        stt_provider="openai",
        stt_model="whisper-1",
        stt_local_model="samolego/whisper-small-slovenian",
        stt_local_enabled=False,
        stt_prompt=DEFAULT_STT_PROMPT,
        tts_provider="openai",
        tts_model="tts-1",
        tts_voice="nova",
        database_url=database_url,
        correction_temperature=0.2,
        conversation_temperature=0.5,
        history_limit=20,
        prompts_dir=root / "prompts",
        locales_dir=root / "locales",
        rest_api_token="test-token",
        admin_telegram_ids=frozenset(),
        port=8080,
        database_pool_min_size=1,
        database_pool_max_size=4,
        redis_url="",
        stt_remote_url="",
        stt_remote_token="",
        stt_fallback_provider="openai",
    )
