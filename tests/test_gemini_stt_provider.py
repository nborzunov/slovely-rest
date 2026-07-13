from __future__ import annotations

from google.genai import types

from chatty_rest.stt.gemini_provider import resolve_gemini_stt_model


def test_resolve_gemini_stt_model_uses_reasoning_presets() -> None:
    low = resolve_gemini_stt_model("gemini-3.1-pro-preview@low")
    mid = resolve_gemini_stt_model("gemini-3.1-pro-preview@mid")
    high = resolve_gemini_stt_model("gemini-3.1-pro-preview@high")

    assert low.api_model == "gemini-3.1-pro-preview"
    assert mid.api_model == "gemini-3.1-pro-preview"
    assert high.api_model == "gemini-3.1-pro-preview"
    assert low.config is not None
    assert mid.config is not None
    assert high.config is not None
    assert low.config.thinking_config is not None
    assert mid.config.thinking_config is not None
    assert high.config.thinking_config is not None
    assert low.config.thinking_config.thinking_level == types.ThinkingLevel.LOW
    assert mid.config.thinking_config.thinking_level == types.ThinkingLevel.MEDIUM
    assert high.config.thinking_config.thinking_level == types.ThinkingLevel.HIGH


def test_resolve_gemini_stt_model_leaves_plain_model_untouched() -> None:
    spec = resolve_gemini_stt_model("gemini-3.5-flash")
    assert spec.api_model == "gemini-3.5-flash"
    assert spec.requested_model == "gemini-3.5-flash"
    assert spec.config is None
