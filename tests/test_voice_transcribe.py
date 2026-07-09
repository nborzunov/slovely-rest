from __future__ import annotations

from dataclasses import dataclass
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

from chatty_rest.api.app import create_app
from chatty_rest.api.deps import AppState
from chatty_rest.stt.base import TranscriptionResult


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
