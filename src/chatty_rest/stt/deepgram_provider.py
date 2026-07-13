from __future__ import annotations

import logging
import os
import time

import httpx

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.media import resolve_audio_upload_metadata

logger = logging.getLogger(__name__)


class DeepgramSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        model_override: str | None = None,
    ) -> None:
        self._settings = settings
        self._store = store
        self._api_key = os.getenv("DEEPGRAM_API_KEY") or ""
        self._model = model_override or "nova-2"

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
                "Deepgram STT requires DEEPGRAM_API_KEY environment variable.",
                retryable=False,
            )

        started = time.perf_counter()
        _, upload_content_type = resolve_audio_upload_metadata(
            filename=filename,
            content_type=content_type,
        )

        headers = {
            "Authorization": f"Token {self._api_key}",
            "Content-Type": upload_content_type,
        }
        params = {
            "model": self._model,
            "language": language,
            "smart_format": "true",
        }

        try:
            timeout = self._settings.stt_timeout_seconds
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(
                    "https://api.deepgram.com/v1/listen",
                    headers=headers,
                    params=params,
                    content=audio_bytes,
                )
                response.raise_for_status()
                payload = response.json()
        except httpx.HTTPStatusError as exc:
            retryable = exc.response.status_code in {408, 429, 500, 502, 503, 504}
            raise STTProviderError(
                f"Deepgram STT HTTP {exc.response.status_code}: {exc.response.text}",
                retryable=retryable,
            ) from exc
        except Exception as exc:
            logger.exception("Deepgram STT error")
            raise STTProviderError(f"Deepgram STT failed: {exc}", retryable=True) from exc

        try:
            channels = payload["results"]["channels"]
            alternatives = channels[0]["alternatives"]
            text = alternatives[0]["transcript"].strip()
        except (KeyError, IndexError) as exc:
            logger.exception("Deepgram STT response format invalid")
            raise STTProviderError(
                "Deepgram STT response format invalid.",
                retryable=False,
            ) from exc

        latency_ms = int((time.perf_counter() - started) * 1000)
        self._store.log_stt(
            user_id=user_id,
            model=self._model,
            audio_size=len(audio_bytes),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return TranscriptionResult(text=text, model=self._model, latency_ms=latency_ms)
