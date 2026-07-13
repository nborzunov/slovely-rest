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
        database_url="postgresql://example",
        correction_temperature=0.2,
        conversation_temperature=0.5,
        history_limit=20,
        prompts_dir=Path("."),
        locales_dir=Path("."),
        rest_api_token="test-token",
        telegram_rest_api_token="telegram-token",
        admin_rest_api_token="admin-token",
        worker_rest_api_token="worker-token",
        admin_telegram_ids=frozenset(),
        port=8080,
        database_pool_min_size=1,
        database_pool_max_size=4,
        redis_url="",
        stt_remote_url="http://stt.test",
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


def test_remote_provider_requires_url(settings: Settings) -> None:
    bad = Settings(**{**settings.__dict__, "stt_remote_url": ""})
    with pytest.raises(ValueError, match="STT_REMOTE_URL"):
        RemoteSTTProvider(bad, _FakeStore())


@pytest.mark.asyncio
async def test_remote_provider_transcribe(monkeypatch, settings: Settings) -> None:
    store = _FakeStore()
    provider = RemoteSTTProvider(settings, store)
    captured: dict = {}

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
            captured.update(kwargs)
            return FakeResponse()

    monkeypatch.setattr("chatty_rest.stt.remote_provider.httpx.AsyncClient", lambda **kw: FakeClient())
    result = await provider.transcribe(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
    )
    assert result.text == "Živjo"
    assert result.model == "whisper-test"
    assert captured["files"]["audio"] == ("sample.mp3", b"audio", "audio/mpeg")
    assert store.stt_logs == [
        {
            "user_id": None,
            "model": "whisper-test",
            "audio_size": 5,
            "latency_ms": 99,
            "request_id": None,
            "practice_turn_id": None,
        }
    ]
