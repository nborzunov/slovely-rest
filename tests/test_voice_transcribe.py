from __future__ import annotations

from dataclasses import dataclass
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from chatty_rest.api.app import create_app
from chatty_rest.api.deps import AppState
from chatty_rest.stt.base import STTProviderError
from chatty_rest.stt.base import TranscriptionResult
from chatty_rest.audio_storage import InMemoryAudioStore


@dataclass
class _FakeState:
    settings: object
    store: MagicMock
    stt_provider: MagicMock
    runtime_config: MagicMock


@pytest.fixture
def api_client(settings) -> TestClient:
    store = MagicMock()
    store.get_last_assistant_message.return_value = "Prejšnji odgovor."
    stt = MagicMock()
    stt.transcribe = AsyncMock(
        return_value=TranscriptionResult(text="Kako si?", latency_ms=120, model="test")
    )
    rc = MagicMock()
    rc.max_voice_bytes = settings.max_voice_bytes
    rc.max_transcript_chars = settings.max_transcript_chars
    state = _FakeState(
        settings=settings, store=store, stt_provider=stt, runtime_config=rc
    )
    app = create_app(state)  # type: ignore[arg-type]
    client = TestClient(app)
    return client


def test_voice_transcribe_returns_text(api_client: TestClient, settings) -> None:
    audio = b"\x00\x01fake-ogg"
    response = api_client.post(
        "/v1/voice/transcribe?user_id=42",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        files={"file": ("voice.ogg", audio, "audio/ogg")},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["text"] == "Kako si?"
    assert body["latency_ms"] == 120


def test_voice_transcribe_deletes_temporary_audio(settings) -> None:
    store = MagicMock()
    store.get_last_assistant_message.return_value = None
    stt = MagicMock()
    stt.transcribe = AsyncMock(
        return_value=TranscriptionResult(text="Dober dan", latency_ms=80, model="test")
    )
    rc = MagicMock()
    rc.max_voice_bytes = settings.max_voice_bytes
    rc.max_transcript_chars = settings.max_transcript_chars
    audio_store = InMemoryAudioStore()
    state = _FakeState(settings=settings, store=store, stt_provider=stt, runtime_config=rc)
    state.audio_store = audio_store  # type: ignore[attr-defined]
    client = TestClient(create_app(state))  # type: ignore[arg-type]

    response = client.post(
        "/v1/voice/transcribe?user_id=42",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        files={"file": ("voice.ogg", b"temporary", "audio/ogg")},
    )

    assert response.status_code == 200
    assert audio_store._objects == {}


def test_voice_transcribe_returns_friendly_error_and_logs_integration_error(settings) -> None:
    store = MagicMock()
    store.get_last_assistant_message.return_value = "Prejšnji odgovor."
    stt = MagicMock()
    stt.transcribe = AsyncMock(
        side_effect=STTProviderError("Gemini STT failed: boom", raw_response='{"error":"boom"}')
    )
    rc = MagicMock()
    rc.max_voice_bytes = settings.max_voice_bytes
    rc.max_transcript_chars = settings.max_transcript_chars
    rc.stt_provider = "chain"
    rc.stt_model = "scribe_v2->fallback->gemini-3.1-pro-preview@high"
    state = _FakeState(
        settings=settings,
        store=store,
        stt_provider=stt,
        runtime_config=rc,
    )
    app = create_app(state)  # type: ignore[arg-type]
    client = TestClient(app)

    audio = b"\x00\x01fake-ogg"
    response = client.post(
        "/v1/voice/transcribe?user_id=42",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        files={"file": ("voice.ogg", audio, "audio/ogg")},
    )

    assert response.status_code == 502
    assert response.json()["detail"] == "We couldn't process your recording. Try to speak louder and more clearly."
    store.log_integration_error.assert_called_once()
    _, kwargs = store.log_integration_error.call_args
    assert kwargs["step"] == "voice.transcribe"
    assert kwargs["provider"] == "chain"
    assert kwargs["details"] == '{"error":"boom"}'
