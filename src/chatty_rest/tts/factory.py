from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.tts.base import TTSProvider
from chatty_rest.tts.runtime_provider import RuntimeTTSProvider


def create_tts_provider(
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig | None = None,
) -> TTSProvider:
    if runtime_config is None:
        from chatty_rest.tts.runtime_provider import _create_tts_impl

        return _create_tts_impl(settings.tts_provider, settings, store, RuntimeConfig(store, settings))
    return RuntimeTTSProvider(settings, store, runtime_config)
