from __future__ import annotations

import asyncio
import logging
import time
from io import BytesIO

from openai import OpenAI

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.prompt import build_stt_prompt

logger = logging.getLogger(__name__)


def uses_transcribe_prompt(model: str) -> bool:
    return model.startswith("gpt-4o-transcribe") or model.startswith("gpt-4o-mini-transcribe")


class OpenAISTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._client = OpenAI(api_key=settings.openai_api_key)
        self._settings = settings
        self._runtime_config = runtime_config
        self._store = store

    @property
    def _model(self) -> str:
        if self._runtime_config is not None:
            return self._runtime_config.stt_model
        return self._settings.stt_model

    @property
    def _prompt(self) -> str:
        if self._runtime_config is not None:
            return self._runtime_config.stt_prompt
        return self._settings.stt_prompt

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        language: str = "sl",
        user_id: int | None = None,
        previous_assistant_message: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> TranscriptionResult:
        timeout = (
            self._runtime_config.stt_timeout_seconds
            if self._runtime_config is not None
            else self._settings.stt_timeout_seconds
        )
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    self._transcribe_sync,
                    audio_bytes,
                    language=language,
                    user_id=user_id,
                    previous_assistant_message=previous_assistant_message,
                    request_id=request_id,
                    practice_turn_id=practice_turn_id,
                ),
                timeout=timeout,
            )
        except TimeoutError as exc:
            raise STTProviderError("Speech transcription timed out.", retryable=True) from exc

    def _transcribe_sync(
        self,
        audio_bytes: bytes,
        *,
        language: str,
        user_id: int | None,
        previous_assistant_message: str | None,
        request_id: str | None,
        practice_turn_id: int | None,
    ) -> TranscriptionResult:
        started = time.perf_counter()
        composed_prompt = build_stt_prompt(self._prompt, previous_assistant_message)
        kwargs: dict = {
            "model": self._model,
            "file": ("audio.ogg", BytesIO(audio_bytes)),
            "language": language,
        }
        if composed_prompt and uses_transcribe_prompt(self._model):
            kwargs["prompt"] = composed_prompt
        try:
            response = self._client.audio.transcriptions.create(**kwargs)
            text = (response.text or "").strip()
        except Exception as exc:  # noqa: BLE001
            logger.exception("OpenAI STT API error")
            raise STTProviderError("Speech transcription failed.", retryable=True) from exc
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
