from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMProvider
from chatty_rest.llm.gemini_provider import GeminiProvider
from chatty_rest.llm.openai_provider import OpenAIProvider


def create_single_provider(
    provider: str,
    settings: Settings,
    store: Store,
    runtime_config: RuntimeConfig | None,
) -> LLMProvider:
    normalized = provider.lower()
    if normalized == "openai":
        return OpenAIProvider(settings, store, runtime_config)
    if normalized == "gemini":
        return GeminiProvider(settings, store, runtime_config)
    raise ValueError(f"Unsupported LLM provider: {provider}")
