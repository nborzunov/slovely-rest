from __future__ import annotations

from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store


@pytest.fixture
def runtime_settings(database_url: str) -> Settings:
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
        llm_provider="gemini",
        stt_provider="local",
        stt_model="gpt-4o-transcribe",
        stt_local_model="samolego/whisper-small-slovenian",
        stt_local_enabled=True,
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
        admin_telegram_ids=frozenset({42}),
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


def test_runtime_config_env_fallback(store: Store, runtime_settings: Settings) -> None:
    runtime = RuntimeConfig(store, runtime_settings, cache_ttl_seconds=0)
    assert runtime.llm_provider == "gemini"
    assert runtime.stt_provider == "local"
    assert runtime.stt_local_model == "samolego/whisper-small-slovenian"
    assert runtime.tts_voice == "nova"
    assert runtime.llm_timeout_seconds == 45.0
    assert runtime.max_message_chars == 4000
    assert runtime.admin_telegram_ids == frozenset({42})


def test_runtime_config_db_override(store: Store, runtime_settings: Settings) -> None:
    store.set_config("llm_provider", "openai")
    store.set_config("stt_provider", "openai")
    store.set_config("stt_model", "whisper-1")
    store.set_config("stt_local_model", "other/model")
    store.set_config("stt_prompt", "Custom prompt")
    store.set_config("tts_voice", "alloy")
    store.set_config("admin_telegram_ids", "99,100")
    runtime = RuntimeConfig(store, runtime_settings, cache_ttl_seconds=0)
    assert runtime.llm_provider == "openai"
    assert runtime.stt_provider == "openai"
    assert runtime.stt_model == "whisper-1"
    assert runtime.stt_local_model == "other/model"
    assert runtime.stt_prompt == "Custom prompt"
    assert runtime.tts_voice == "alloy"
    assert runtime.admin_telegram_ids == frozenset({99, 100})
