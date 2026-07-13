from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProvider, TranscriptionResult
from chatty_rest.stt.chained_provider import ChainedSTTProvider
from chatty_rest.stt.openai_provider import OpenAISTTProvider
from chatty_rest.stt.remote_provider import RemoteSTTProvider


def _create_stt_impl(
    provider: str,
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig,
) -> STTProvider:
    normalized = provider.lower()
    if normalized == "openai":
        return OpenAISTTProvider(settings, store, runtime_config)
    if normalized == "chain":
        return ChainedSTTProvider(settings, store, requested_model=runtime_config.stt_model)
    if normalized == "remote":
        return RemoteSTTProvider(settings, store, runtime_config)
    raise ValueError(f"Unsupported STT provider: {provider}")


class RuntimeSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig,
    ) -> None:
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config
        self._impl: STTProvider | None = None
        self._impl_key: str | None = None

    def _delegate(self) -> STTProvider:
        provider = self._runtime_config.stt_provider
        if provider != self._impl_key or self._impl is None:
            self._impl = _create_stt_impl(provider, self._settings, self._store, self._runtime_config)
            self._impl_key = provider
        return self._impl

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
        return await self._delegate().transcribe(
            audio_bytes,
            filename=filename,
            content_type=content_type,
            language=language,
            user_id=user_id,
            previous_assistant_message=previous_assistant_message,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
