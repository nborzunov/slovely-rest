from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMProvider
from chatty_rest.llm.fallback_provider import FallbackLLMProvider
from chatty_rest.llm.runtime_provider import RuntimeLLMProvider
from chatty_rest.llm.single_provider import create_single_provider


def create_provider(
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig | None = None,
) -> LLMProvider:
    if runtime_config is not None:
        return RuntimeLLMProvider(settings, store, runtime_config)

    primary = settings.llm_provider.lower()
    fallback = "openai" if primary == "gemini" else "gemini"
    if primary not in {"openai", "gemini"}:
        raise ValueError(f"Unsupported LLM provider: {settings.llm_provider}")
    return FallbackLLMProvider(
        create_single_provider(primary, settings, store, runtime_config),
        create_single_provider(fallback, settings, store, runtime_config),
        primary_name=primary,
        fallback_name=fallback,
        store=store,
        settings=settings,
    )
