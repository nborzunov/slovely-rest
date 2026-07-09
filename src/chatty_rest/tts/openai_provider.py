from __future__ import annotations

import asyncio
import logging
import time

from openai import OpenAI

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.tts.audio import mp3_to_ogg_opus
from chatty_rest.tts.base import SynthesisResult, TTSProviderError

logger = logging.getLogger(__name__)


from typing import TYPE_CHECKING
if TYPE_CHECKING:
    from chatty_rest.core.request_context import RequestContext


class OpenAITTSProvider:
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
            return self._runtime_config.tts_model
        return self._settings.tts_model

    @property
    def _voice(self) -> str:
        if self._runtime_config is not None:
            return self._runtime_config.tts_voice
        return self._settings.tts_voice

    async def synthesize(
        self,
        text: str,
        *,
        user_id: int | None = None,
        speed: float = 1.0,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> SynthesisResult:
        timeout = (
            self._runtime_config.tts_timeout_seconds
            if self._runtime_config is not None
            else self._settings.tts_timeout_seconds
        )
        if request_context is not None:
            rem = request_context.remaining_ms()
            if rem is not None:
                timeout = min(timeout, max(1.0, rem / 1000.0))
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    self._synthesize_sync,
                    text,
                    user_id=user_id,
                    speed=speed,
                    request_id=request_id,
                    practice_turn_id=practice_turn_id,
                    timeout=timeout,
                ),
                timeout=timeout,
            )
        except TimeoutError as exc:
            raise TTSProviderError("Speech synthesis timed out.", retryable=True) from exc

    def _synthesize_sync(
        self,
        text: str,
        *,
        user_id: int | None,
        speed: float,
        request_id: str | None,
        practice_turn_id: int | None,
        timeout: float | None = None,
    ) -> SynthesisResult:
        started = time.perf_counter()
        try:
            response = self._client.audio.speech.create(
                model=self._model,
                voice=self._voice,
                input=text,
                response_format="mp3",
                speed=speed,
                timeout=timeout,
            )
            ogg_audio = mp3_to_ogg_opus(response.content)
        except Exception as exc:  # noqa: BLE001
            logger.exception("OpenAI TTS API error")
            raise TTSProviderError("Speech synthesis failed.", retryable=True) from exc
        latency_ms = int((time.perf_counter() - started) * 1000)
        self._store.log_tts(
            user_id=user_id,
            model=self._model,
            text_length=len(text),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return SynthesisResult(audio=ogg_audio, model=self._model, latency_ms=latency_ms)
