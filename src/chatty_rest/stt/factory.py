from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProvider
from chatty_rest.stt.runtime_provider import RuntimeSTTProvider


def create_stt_provider(
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig | None = None,
) -> STTProvider:
    if runtime_config is None:
        from chatty_rest.stt.runtime_provider import _create_stt_impl

        return _create_stt_impl(settings.stt_provider, settings, store, RuntimeConfig(store, settings))
    return RuntimeSTTProvider(settings, store, runtime_config)
