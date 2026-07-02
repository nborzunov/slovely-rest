#!/usr/bin/env python3
"""Shared helpers for eval scripts that run LLM providers."""

from __future__ import annotations

from dataclasses import replace

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMProvider
from chatty_rest.llm.factory import create_provider

SUPPORTED_LLM_PROVIDERS = ("openai", "gemini")


def settings_for_llm_provider(base: Settings, provider: str) -> Settings:
    normalized = provider.lower()
    if normalized not in SUPPORTED_LLM_PROVIDERS:
        raise ValueError(f"Unsupported LLM provider: {provider}")
    return replace(base, llm_provider=normalized)


def create_llm_provider(
    settings: Settings,
    store: Store,
    *,
    provider: str,
) -> LLMProvider:
    return create_provider(settings_for_llm_provider(settings, provider), store)


def model_name_for_provider(settings: Settings, provider: str) -> str:
    normalized = provider.lower()
    if normalized == "openai":
        return (
            f"correction={settings.openai_correction_model}, "
            f"conversation={settings.openai_conversation_model}"
        )
    if normalized == "gemini":
        return (
            f"correction={settings.gemini_correction_model}, "
            f"conversation={settings.gemini_conversation_model}"
        )
    raise ValueError(f"Unsupported LLM provider: {provider}")
