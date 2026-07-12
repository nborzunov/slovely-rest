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
    analytics_rollup_runs,
    analytics_rollups,
    retention_run_history,
    practice_replay_summaries,
    practice_turns,
    experiment_metrics,
    experiment_status_history,
    experiment_exposures,
    experiment_assignments,
    experiment_variants,
    experiments,
    feature_flag_status_history,
    feature_exposures,
    feature_assignments,
    feature_flag_overrides,
    feature_flag_variants,
    feature_flags,
    analytics_events,
    audit_log,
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
    stt_reports,
    user_identities,
    chat_turns
RESTART IDENTITY
"""


@pytest.fixture(scope="session")
def database_url() -> str:
    url = _normalize_database_url(
        os.getenv("DATABASE_URL", DEFAULT_TEST_DATABASE_URL)
    )
    try:
        with psycopg.connect(url) as conn:
            conn.execute("DROP SCHEMA public CASCADE; CREATE SCHEMA public;")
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
        llm_timeout_seconds=45.0,
        stt_timeout_seconds=45.0,
        tts_timeout_seconds=30.0,
        practice_turn_max_budget_ms=45_000,
        practice_turn_min_fallback_budget_ms=2_500,
        practice_turn_min_tts_budget_ms=2_500,
        max_message_chars=4000,
        max_voice_bytes=20_000_000,
        max_transcript_chars=4000,
        max_reply_audio_bytes=4_000_000,
        database_url=database_url,
        correction_temperature=0.2,
        conversation_temperature=0.5,
        history_limit=20,
        prompts_dir=root / "prompts",
        locales_dir=root / "locales",
        rest_api_token="test-token",
        telegram_rest_api_token="telegram-token",
        admin_rest_api_token="admin-token",
        worker_rest_api_token="worker-token",
        admin_telegram_ids=frozenset(),
        port=8080,
        database_pool_min_size=1,
        database_pool_max_size=4,
        redis_url="",
        stt_remote_url="",
        stt_remote_token="",
        stt_fallback_provider="openai",
        openai_admin_api_key="",
        google_billing_project_id="",
        google_billing_dataset="",
        google_billing_table="",
        google_billing_access_token="",
        google_billing_service_filter="Generative AI",
        railway_billing_api_token="",
        railway_billing_graphql_query="",
        jwt_secret="test-secret-at-least-32-chars-long-1234567890",
        jwt_algorithm="HS256",
        allowed_origins=[],
        google_client_id="google-client-id",
        telegram_bot_token="test-bot-token",
    )
