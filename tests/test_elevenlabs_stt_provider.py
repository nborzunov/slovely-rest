from __future__ import annotations

import os
from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.stt.elevenlabs_provider import ElevenLabsSTTProvider


class _FakeStore:
    def log_stt(self, **kwargs) -> None:
        return None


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
        stt_provider="elevenlabs",
        stt_model="scribe_v2",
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


@pytest.mark.asyncio
async def test_elevenlabs_provider_sends_quality_focused_request(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key")
    provider = ElevenLabsSTTProvider(settings, _FakeStore())
    captured: dict = {}

    class FakeResponse:
        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"text": "Zivjo", "language_code": "sl", "language_probability": 0.98}

    class FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            return None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, url: str, *, headers: dict, data: dict, files: dict):
            captured["url"] = url
            captured["headers"] = headers
            captured["data"] = data
            captured["files"] = files
            return FakeResponse()

    monkeypatch.setattr("chatty_rest.stt.elevenlabs_provider.httpx.AsyncClient", FakeClient)

    result = await provider.transcribe(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
    )

    assert captured["data"]["language_code"] == "sl"
    assert captured["data"]["tag_audio_events"] == "false"
    assert captured["data"]["temperature"] == "0"
    assert captured["data"]["timestamps_granularity"] == "none"
    assert result.raw_response is not None
    assert '"language_code": "sl"' in result.raw_response


@pytest.mark.asyncio
async def test_elevenlabs_provider_rejects_cyrillic_output(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    monkeypatch.setenv("ELEVENLABS_API_KEY", "test-key")
    provider = ElevenLabsSTTProvider(settings, _FakeStore())

    class FakeResponse:
        def __init__(self, text: str) -> None:
            self._text = text

        def raise_for_status(self) -> None:
            return None

        def json(self) -> dict:
            return {"text": self._text}

    class FakeClient:
        def __init__(self, *args, **kwargs) -> None:
            return None

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return None

        async def post(self, url: str, *, headers: dict, data: dict, files: dict):
            return FakeResponse("Каково мне имя?")

    monkeypatch.setattr("chatty_rest.stt.elevenlabs_provider.httpx.AsyncClient", FakeClient)

    with pytest.raises(Exception, match="Cyrillic output") as exc_info:
        await provider.transcribe(
            b"audio",
            filename="sample.mp3",
            content_type="audio/mpeg",
            language="sl",
        )
    assert getattr(exc_info.value, "raw_response", None) is not None
