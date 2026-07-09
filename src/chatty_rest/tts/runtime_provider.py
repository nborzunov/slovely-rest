from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.tts.base import SynthesisResult, TTSProvider
from chatty_rest.tts.openai_provider import OpenAITTSProvider


def _create_tts_impl(
    provider: str,
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig,
) -> TTSProvider:
    normalized = provider.lower()
    if normalized == "openai":
        return OpenAITTSProvider(settings, store, runtime_config)
    raise ValueError(f"Unsupported TTS provider: {provider}")


from typing import TYPE_CHECKING
if TYPE_CHECKING:
    from chatty_rest.core.request_context import RequestContext


class RuntimeTTSProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig,
    ) -> None:
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config
        self._impl: TTSProvider | None = None
        self._impl_key: str | None = None

    def _delegate(self) -> TTSProvider:
        provider = self._runtime_config.tts_provider
        if provider != self._impl_key or self._impl is None:
            self._impl = _create_tts_impl(provider, self._settings, self._store, self._runtime_config)
            self._impl_key = provider
        return self._impl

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
        return await self._delegate().synthesize(
            text,
            user_id=user_id,
            speed=speed,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            request_context=request_context,
        )
