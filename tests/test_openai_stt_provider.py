from __future__ import annotations

import json
from io import BytesIO
from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.stt.openai_provider import OpenAISTTProvider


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
        stt_provider="openai",
        stt_model="gpt-4o-transcribe",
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


def test_openai_provider_preserves_uploaded_audio_metadata(settings: Settings) -> None:
    provider = OpenAISTTProvider(settings, _FakeStore())
    captured: dict = {}

    class FakeTranscriptions:
        def create(self, **kwargs):
            captured.update(kwargs)

            class Response:
                text = "Zivjo"

            return Response()

    provider._client = type("FakeClient", (), {"audio": type("FakeAudio", (), {"transcriptions": FakeTranscriptions()})()})()

    provider._transcribe_sync(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
        user_id=None,
        previous_assistant_message=None,
        request_id=None,
        practice_turn_id=None,
    )

    upload = captured["file"]
    assert upload[0] == "sample.mp3"
    assert upload[2] == "audio/mpeg"
    assert isinstance(upload[1], BytesIO)


def test_openai_provider_stores_raw_response(settings: Settings) -> None:
    provider = OpenAISTTProvider(settings, _FakeStore())

    class FakeResponse:
        text = "Zivjo"

        def model_dump_json(self, exclude_none: bool = True) -> str:
            return json.dumps({"text": self.text, "language": "sl"}, ensure_ascii=False)

    class FakeTranscriptions:
        def create(self, **kwargs):
            return FakeResponse()

    provider._client = type("FakeClient", (), {"audio": type("FakeAudio", (), {"transcriptions": FakeTranscriptions()})()})()

    result = provider._transcribe_sync(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
        user_id=None,
        previous_assistant_message=None,
        request_id=None,
        practice_turn_id=None,
    )

    assert result.raw_response is not None
    assert '"language": "sl"' in result.raw_response
