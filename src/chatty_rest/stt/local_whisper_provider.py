from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.audio import ogg_bytes_to_mono_float32
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.prompt import build_stt_prompt

logger = logging.getLogger(__name__)

_pipeline: Any | None = None
_pipeline_model_id: str | None = None


class LocalWhisperSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._settings = settings
        self._runtime_config = runtime_config
        self._store = store

    @property
    def _model_id(self) -> str:
        if self._runtime_config is not None:
            return self._runtime_config.stt_local_model
        return self._settings.stt_local_model

    @property
    def _base_prompt(self) -> str:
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

    def _get_pipeline(self) -> Any:
        global _pipeline, _pipeline_model_id
        if _pipeline is not None and _pipeline_model_id == self._model_id:
            return _pipeline
        try:
            import torch
            from transformers import pipeline
        except ImportError as exc:
            raise STTProviderError(
                "Local STT requires pip install -e '.[stt-local]'.",
                retryable=False,
            ) from exc
        device = 0 if torch.cuda.is_available() else -1
        logger.info("Loading local Whisper model %s (device=%s)", self._model_id, device)
        _pipeline = pipeline(
            "automatic-speech-recognition",
            model=self._model_id,
            device=device,
        )
        _pipeline_model_id = self._model_id
        return _pipeline

    def _whisper_language(self, language: str) -> str:
        if language == "sl":
            return "slovenian"
        return language

    def _apply_whisper_prompt(self, pipe: Any, prompt: str, generate_kwargs: dict[str, Any]) -> None:
        if not prompt:
            return
        tokenizer = getattr(pipe, "tokenizer", None)
        if tokenizer is None or not hasattr(tokenizer, "get_prompt_ids"):
            return
        try:
            prompt_ids = tokenizer.get_prompt_ids(prompt, return_tensors="pt")
            device = getattr(getattr(pipe, "model", None), "device", None)
            if device is not None:
                prompt_ids = prompt_ids.to(device)
            generate_kwargs["prompt_ids"] = prompt_ids
        except Exception:
            logger.warning(
                "Could not apply Whisper prompt_ids; transcribing without context",
                exc_info=True,
            )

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
        prompt = build_stt_prompt(self._base_prompt, previous_assistant_message)
        try:
            pipe = self._get_pipeline()
            audio_array = ogg_bytes_to_mono_float32(audio_bytes)
            generate_kwargs: dict[str, Any] = {
                "language": self._whisper_language(language),
                "task": "transcribe",
            }
            self._apply_whisper_prompt(pipe, prompt, generate_kwargs)
            result = pipe(
                {"array": audio_array, "sampling_rate": 16000},
                generate_kwargs=generate_kwargs,
            )
            text = (result.get("text") if isinstance(result, dict) else str(result)).strip()
        except STTProviderError:
            raise
        except Exception as exc:  # noqa: BLE001
            logger.exception("Local Whisper STT error")
            raise STTProviderError("Speech transcription failed.", retryable=True) from exc
        latency_ms = int((time.perf_counter() - started) * 1000)
        self._store.log_stt(
            user_id=user_id,
            model=self._model_id,
            audio_size=len(audio_bytes),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return TranscriptionResult(text=text, model=self._model_id, latency_ms=latency_ms)
