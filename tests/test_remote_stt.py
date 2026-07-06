from __future__ import annotations

from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.stt.remote_provider import RemoteSTTProvider


class _FakeStore:
    def __init__(self) -> None:
        self.stt_logs: list[dict] = []

    def log_stt(self, **kwargs) -> None:
        self.stt_logs.append(kwargs)


@pytest.fixture
def settings() -> Settings:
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
        stt_provider="remote",
        stt_model="whisper-1",
        stt_local_model="samolego/whisper-small-slovenian",
        stt_local_enabled=False,
        stt_prompt=DEFAULT_STT_PROMPT,
        tts_provider="openai",
        tts_model="tts-1",
        tts_voice="nova",
        database_url="postgresql://example",
        correction_temperature=0.2,
        conversation_temperature=0.5,
        history_limit=20,
        prompts_dir=Path("."),
        locales_dir=Path("."),
        rest_api_token="test-token",
        admin_telegram_ids=frozenset(),
        port=8080,
        database_pool_min_size=1,
        database_pool_max_size=4,
        redis_url="",
        stt_remote_url="http://stt.test",
        stt_remote_token="",
        stt_fallback_provider="openai",
    )


def test_remote_provider_requires_url(settings: Settings) -> None:
    bad = Settings(**{**settings.__dict__, "stt_remote_url": ""})
    with pytest.raises(ValueError, match="STT_REMOTE_URL"):
        RemoteSTTProvider(bad, _FakeStore())


@pytest.mark.asyncio
async def test_remote_provider_transcribe(monkeypatch, settings: Settings) -> None:
    store = _FakeStore()
    provider = RemoteSTTProvider(settings, store)

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"text": "Živjo", "model": "whisper-test", "latency_ms": 99}

    class FakeClient:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, *args, **kwargs):
            return FakeResponse()

    monkeypatch.setattr("chatty_rest.stt.remote_provider.httpx.AsyncClient", lambda **kw: FakeClient())
    result = await provider.transcribe(b"audio", language="sl")
    assert result.text == "Živjo"
    assert result.model == "whisper-test"
    assert store.stt_logs == [
        {
            "user_id": None,
            "model": "whisper-test",
            "audio_size": 5,
            "latency_ms": 99,
        }
    ]
