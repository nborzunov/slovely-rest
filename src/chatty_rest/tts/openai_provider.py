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
    ) -> SynthesisResult:
        return await asyncio.to_thread(
            self._synthesize_sync,
            text,
            user_id=user_id,
            speed=speed,
        )

    def _synthesize_sync(
        self,
        text: str,
        *,
        user_id: int | None,
        speed: float,
    ) -> SynthesisResult:
        started = time.perf_counter()
        try:
            response = self._client.audio.speech.create(
                model=self._model,
                voice=self._voice,
                input=text,
                response_format="mp3",
                speed=speed,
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
        )
        return SynthesisResult(audio=ogg_audio, model=self._model, latency_ms=latency_ms)
