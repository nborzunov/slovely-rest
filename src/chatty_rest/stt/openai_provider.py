from __future__ import annotations

import asyncio
import json
import logging
import time
from io import BytesIO

from openai import OpenAI

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.media import resolve_audio_upload_metadata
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
        filename: str | None = None,
        content_type: str | None = None,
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
                    filename=filename,
                    content_type=content_type,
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
        filename: str | None,
        content_type: str | None,
        language: str,
        user_id: int | None,
        previous_assistant_message: str | None,
        request_id: str | None,
        practice_turn_id: int | None,
    ) -> TranscriptionResult:
        started = time.perf_counter()
        composed_prompt = build_stt_prompt(self._prompt, previous_assistant_message)
        upload_filename, upload_content_type = resolve_audio_upload_metadata(
            filename=filename,
            content_type=content_type,
        )
        kwargs: dict = {
            "model": self._model,
            "file": (upload_filename, BytesIO(audio_bytes), upload_content_type),
            "language": language,
        }
        if composed_prompt and uses_transcribe_prompt(self._model):
            kwargs["prompt"] = composed_prompt
        try:
            response = self._client.audio.transcriptions.create(**kwargs)
            text = (response.text or "").strip()
            raw_response = _serialize_openai_transcription_response(response)
        except Exception as exc:  # noqa: BLE001
            logger.exception("OpenAI STT API error")
            raise STTProviderError(f"OpenAI STT failed: {exc}", retryable=True) from exc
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


def _serialize_openai_transcription_response(response: object) -> str:
    if hasattr(response, "model_dump_json"):
        return response.model_dump_json(exclude_none=True)
    if hasattr(response, "model_dump"):
        return json.dumps(response.model_dump(exclude_none=True), ensure_ascii=False)

    payload: dict[str, object] = {}
    text = getattr(response, "text", None)
    if isinstance(text, str):
        payload["text"] = text
    if not payload:
        payload["repr"] = repr(response)
    return json.dumps(payload, ensure_ascii=False)
