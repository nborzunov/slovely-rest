from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig

_CONVERSATION_PASS_TYPES = frozenset({"conversation", "opener"})


def gemini_model_for_pass(
    settings: Settings,
    runtime_config: RuntimeConfig | None,
    pass_type: str | None,
) -> str:
    if pass_type in _CONVERSATION_PASS_TYPES:
        if runtime_config is not None:
            return runtime_config.gemini_conversation_model
        return settings.gemini_conversation_model
    if runtime_config is not None:
        return runtime_config.gemini_correction_model
    return settings.gemini_correction_model


def openai_model_for_pass(
    settings: Settings,
    runtime_config: RuntimeConfig | None,
    pass_type: str | None,
) -> str:
    if pass_type in _CONVERSATION_PASS_TYPES:
        if runtime_config is not None:
            return runtime_config.openai_conversation_model
        return settings.openai_conversation_model
    if runtime_config is not None:
        return runtime_config.openai_correction_model
    return settings.openai_correction_model
