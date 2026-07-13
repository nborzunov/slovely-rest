from __future__ import annotations

from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.stt.gemini_provider import GeminiSTTProvider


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
        gemini_model="gemini-3.5-flash",
        gemini_correction_model="gemini-2.5-pro",
        gemini_conversation_model="gemini-2.5-flash",
        llm_provider="gemini",
        stt_provider="gemini",
        stt_model="gemini-3.5-flash",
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
async def test_gemini_provider_uses_shared_stt_prompt(monkeypatch: pytest.MonkeyPatch, settings: Settings) -> None:
    provider = GeminiSTTProvider(settings, _FakeStore())
    captured: dict = {}

    class FakeModels:
        def generate_content(self, **kwargs):
            captured.update(kwargs)

            class Response:
                text = '{"transcript":"Zivjo"}'

            return Response()

    provider._client = type("FakeClient", (), {"models": FakeModels()})()

    await provider.transcribe(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
        previous_assistant_message="Kako si danes?",
    )

    assert "Transcribe spoken Slovenian exactly as heard." in captured["contents"][1]
    assert "Previous: Kako si danes?" in captured["contents"][1]
    assert "Return strict JSON only" in captured["contents"][1]
    assert provider._model == "gemini-3.5-flash"


@pytest.mark.asyncio
async def test_gemini_provider_rejects_explanatory_output(settings: Settings) -> None:
    provider = GeminiSTTProvider(settings, _FakeStore())

    class FakeModels:
        def generate_content(self, **kwargs):
            class Response:
                text = (
                    'Your transcription is perfectly correct! '
                    'Here is a quick breakdown. '
                    'Transcription: "Dostop do jasli in vrtcev za vse otroke."'
                )

            return Response()

    provider._client = type("FakeClient", (), {"models": FakeModels()})()

    with pytest.raises(Exception, match="non-JSON output"):
        await provider.transcribe(
            b"audio",
            filename="sample.mp3",
            content_type="audio/mpeg",
            language="sl",
        )
