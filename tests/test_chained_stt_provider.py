from __future__ import annotations

import json
from pathlib import Path

import pytest

from chatty_rest.config import DEFAULT_STT_PROMPT, Settings
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.chained_provider import ChainedSTTProvider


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
        stt_provider="chain",
        stt_model="scribe_v2->fallback->gpt-4o-transcribe",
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
async def test_chain_returns_elevenlabs_when_confidence_is_good(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gpt-4o-transcribe",
    )

    async def first_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="Danes je lepo vreme.",
            model="scribe_v2",
            latency_ms=111,
            raw_response=json.dumps(
                {
                    "text": "Danes je lepo vreme.",
                    "language_code": "slv",
                    "language_probability": 1,
                    "words": [
                        {"type": "word", "text": "Danes", "logprob": -0.01},
                        {"type": "word", "text": "je", "logprob": -0.02},
                        {"type": "word", "text": "lepo", "logprob": -0.03},
                        {"type": "word", "text": "vreme", "logprob": -0.01},
                    ],
                },
                ensure_ascii=False,
            ),
        )

    async def fallback_transcribe(*args, **kwargs):
        raise AssertionError("fallback should not run")

    provider._first.transcribe = first_transcribe
    provider._fallback.transcribe = fallback_transcribe

    result = await provider.transcribe(b"audio", filename="sample.wav", language="sl")

    payload = json.loads(result.raw_response or "{}")
    assert result.text == "Danes je lepo vreme."
    assert payload["selected_stage"] == "elevenlabs"
    assert payload["fallback_triggered"] is False
    assert len(payload["stages"]) == 1


@pytest.mark.asyncio
async def test_chain_falls_back_to_openai_when_elevenlabs_is_suspicious(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gpt-4o-transcribe",
    )

    async def first_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="Ureditila si bom frizuro.",
            model="scribe_v2",
            latency_ms=120,
            raw_response=json.dumps(
                {
                    "text": "Ureditila si bom frizuro.",
                    "language_code": "slv",
                    "language_probability": 1,
                    "words": [
                        {"type": "word", "text": "Ureditila", "logprob": -0.41},
                        {"type": "word", "text": "si", "logprob": -0.02},
                        {"type": "word", "text": "bom", "logprob": -0.01},
                        {"type": "word", "text": "frizuro", "logprob": -0.01},
                    ],
                },
                ensure_ascii=False,
            ),
        )

    async def fallback_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="Uredila si bom frizuro.",
            model="gpt-4o-transcribe",
            latency_ms=210,
            raw_response=json.dumps({"text": "Uredila si bom frizuro."}, ensure_ascii=False),
        )

    provider._first.transcribe = first_transcribe
    provider._fallback.transcribe = fallback_transcribe

    result = await provider.transcribe(b"audio", filename="sample.wav", language="sl")

    payload = json.loads(result.raw_response or "{}")
    assert result.text == "Uredila si bom frizuro."
    assert result.latency_ms == 330
    assert payload["selected_stage"] == "openai_fallback"
    assert payload["fallback_triggered"] is True
    assert payload["decision"]["reason"] == "elevenlabs_suspicious"
    assert len(payload["stages"]) == 2


@pytest.mark.asyncio
async def test_chain_does_not_fallback_on_weak_tail_only(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gpt-4o-transcribe",
    )

    async def first_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="V stavku manjka presledek.",
            model="scribe_v2",
            latency_ms=120,
            raw_response=json.dumps(
                {
                    "text": "V stavku manjka presledek.",
                    "language_code": "slv",
                    "language_probability": 1,
                    "words": [
                        {"type": "word", "text": "V", "logprob": -0.0003},
                        {"type": "word", "text": "stavku", "logprob": -0.0714},
                        {"type": "word", "text": "manjka", "logprob": -0.0071},
                        {"type": "word", "text": "presledek.", "logprob": -0.3409},
                    ],
                },
                ensure_ascii=False,
            ),
        )

    async def fallback_transcribe(*args, **kwargs):
        raise AssertionError("fallback should not run")

    provider._first.transcribe = first_transcribe
    provider._fallback.transcribe = fallback_transcribe

    result = await provider.transcribe(b"audio", filename="sample.wav", language="sl")

    payload = json.loads(result.raw_response or "{}")
    assert result.text == "V stavku manjka presledek."
    assert payload["selected_stage"] == "elevenlabs"
    assert payload["fallback_triggered"] is False


@pytest.mark.asyncio
async def test_chain_keeps_both_stage_payloads_when_openai_fails(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gpt-4o-transcribe",
    )

    async def first_transcribe(*args, **kwargs):
        raise STTProviderError(
            "ElevenLabs STT returned Cyrillic output for Slovenian audio: Каково мне имя?",
            retryable=False,
            raw_response=json.dumps({"text": "Каково мне имя?"}, ensure_ascii=False),
        )

    async def fallback_transcribe(*args, **kwargs):
        raise STTProviderError(
            "OpenAI STT failed: boom",
            retryable=True,
            raw_response=json.dumps({"text": ""}, ensure_ascii=False),
        )

    provider._first.transcribe = first_transcribe
    provider._fallback.transcribe = fallback_transcribe

    with pytest.raises(STTProviderError) as exc_info:
        await provider.transcribe(b"audio", filename="sample.wav", language="sl")

    payload = json.loads(exc_info.value.raw_response or "{}")
    assert payload["fallback_triggered"] is True
    assert payload["selected_stage"] is None
    assert len(payload["stages"]) == 2


@pytest.mark.asyncio
async def test_chain_uses_raw_uploaded_audio(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gpt-4o-transcribe",
    )

    seen: dict[str, str | None] = {}

    async def first_transcribe(audio_bytes, **kwargs):
        seen["filename"] = kwargs.get("filename")
        seen["content_type"] = kwargs.get("content_type")
        return TranscriptionResult(
            text="Danes je lepo vreme.",
            model="scribe_v2",
            latency_ms=111,
            raw_response=json.dumps(
                {
                    "text": "Danes je lepo vreme.",
                    "language_code": "slv",
                    "language_probability": 1,
                    "words": [
                        {"type": "word", "text": "Danes", "logprob": -0.01},
                        {"type": "word", "text": "je", "logprob": -0.02},
                    ],
                },
                ensure_ascii=False,
            ),
        )

    provider._first.transcribe = first_transcribe

    result = await provider.transcribe(
        b"audio",
        filename="sample.mp3",
        content_type="audio/mpeg",
        language="sl",
    )

    payload = json.loads(result.raw_response or "{}")
    assert seen["filename"] == "sample.mp3"
    assert seen["content_type"] == "audio/mpeg"


@pytest.mark.asyncio
async def test_chain_supports_gemini_fallback(settings: Settings) -> None:
    provider = ChainedSTTProvider(
        settings,
        _FakeStore(),
        requested_model="scribe_v2->fallback->gemini-3.1-pro-preview@high",
    )

    async def first_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="Ureditila si bom frizuro.",
            model="scribe_v2",
            latency_ms=120,
            raw_response=json.dumps(
                {
                    "text": "Ureditila si bom frizuro.",
                    "language_code": "slv",
                    "language_probability": 1,
                    "words": [
                        {"type": "word", "text": "Ureditila", "logprob": -0.41},
                        {"type": "word", "text": "si", "logprob": -0.02},
                        {"type": "word", "text": "bom", "logprob": -0.01},
                        {"type": "word", "text": "frizuro", "logprob": -0.01},
                    ],
                },
                ensure_ascii=False,
            ),
        )

    async def fallback_transcribe(*args, **kwargs):
        return TranscriptionResult(
            text="Uredila si bom frizuro.",
            model="gemini-3.1-pro-preview@high",
            latency_ms=310,
            raw_response=json.dumps({"transcript": "Uredila si bom frizuro."}, ensure_ascii=False),
        )

    provider._first.transcribe = first_transcribe
    provider._fallback.transcribe = fallback_transcribe

    result = await provider.transcribe(b"audio", filename="sample.wav", language="sl")

    payload = json.loads(result.raw_response or "{}")
    assert result.text == "Uredila si bom frizuro."
    assert payload["selected_stage"] == "gemini_fallback"
    assert payload["stages"][1]["provider"] == "gemini"
