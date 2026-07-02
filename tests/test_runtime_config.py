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
        telegram_bot_token="x",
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
        admin_username="admin",
        admin_password_hash="",
        admin_session_secret="",
        admin_telegram_ids=frozenset({42}),
        admin_port=8000,
        admin_enabled=False,
    )


def test_runtime_config_env_fallback(store: Store, runtime_settings: Settings) -> None:
    runtime = RuntimeConfig(store, runtime_settings, cache_ttl_seconds=0)
    assert runtime.llm_provider == "gemini"
    assert runtime.stt_provider == "local"
    assert runtime.stt_local_model == "samolego/whisper-small-slovenian"
    assert runtime.tts_voice == "nova"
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
