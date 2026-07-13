from __future__ import annotations

import json
import logging
import os
import time

import httpx

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.media import resolve_audio_upload_metadata
from chatty_rest.stt.validation import contains_cyrillic, normalize_transcript_text

logger = logging.getLogger(__name__)


class ElevenLabsSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        model_override: str | None = None,
    ) -> None:
        self._settings = settings
        self._store = store
        self._api_key = os.getenv("ELEVENLABS_API_KEY") or os.getenv("ELEVEN_API_KEY") or ""
        self._model = model_override or "scribe_v2"

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        filename: str | None = None,
        content_type: str | None = None,
        language: str = "sl",
        user_id: int | None = None,
        previous_assistant_message: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> TranscriptionResult:
        if not self._api_key:
            raise STTProviderError(
                "ElevenLabs STT requires ELEVENLABS_API_KEY environment variable.",
                retryable=False,
            )

        started = time.perf_counter()
        upload_filename, upload_content_type = resolve_audio_upload_metadata(
            filename=filename,
            content_type=content_type,
        )

        headers = {
            "xi-api-key": self._api_key,
        }
        data = {
            "model_id": self._model,
            "language_code": language,
            "tag_audio_events": "false",
            "temperature": "0",
            "timestamps_granularity": "none",
        }
        files = {
            "file": (upload_filename, audio_bytes, upload_content_type),
        }

        text, raw_response = await self._transcribe_with_validation(headers, data, files)
        latency_ms = int((time.perf_counter() - started) * 1000)
        self._store.log_stt(
            user_id=user_id,
            model=self._model,
            audio_size=len(audio_bytes),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return TranscriptionResult(
            text=text,
            model=self._model,
            latency_ms=latency_ms,
            raw_response=raw_response,
        )

    async def _transcribe_with_validation(
        self,
        headers: dict[str, str],
        data: dict[str, str],
        files: dict[str, tuple[str, bytes, str]],
    ) -> tuple[str, str]:
        try:
            timeout = self._settings.stt_timeout_seconds
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(
                    "https://api.elevenlabs.io/v1/speech-to-text",
                    headers=headers,
                    data=data,
                    files=files,
                )
                response.raise_for_status()
                payload = response.json()
        except httpx.HTTPStatusError as exc:
            retryable = exc.response.status_code in {408, 429, 500, 502, 503, 504}
            raise STTProviderError(
                f"ElevenLabs STT HTTP {exc.response.status_code}: {exc.response.text}",
                retryable=retryable,
                raw_response=exc.response.text,
            ) from exc
        except Exception as exc:
            logger.exception("ElevenLabs STT error")
            raise STTProviderError(f"ElevenLabs STT failed: {exc}", retryable=True) from exc

        raw_response = json.dumps(payload, ensure_ascii=False)
        text = normalize_transcript_text(payload.get("text", ""))
        if contains_cyrillic(text):
            raise STTProviderError(
                f"ElevenLabs STT returned Cyrillic output for Slovenian audio: {text[:200]}",
                retryable=False,
                raw_response=raw_response,
            )
        return text, raw_response
