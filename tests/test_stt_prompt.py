from __future__ import annotations

from chatty_rest.stt.prompt import STT_CONTEXT_MAX_CHARS, build_stt_prompt


def test_build_stt_prompt_without_context() -> None:
    assert build_stt_prompt("Slovenian practice.", None) == "Slovenian practice."
    assert build_stt_prompt("Slovenian practice.", "") == "Slovenian practice."


def test_build_stt_prompt_with_context() -> None:
    result = build_stt_prompt("Base.", "Kako si danes?")
    assert result.startswith("Base.")
    assert "Previous: Kako si danes?" in result


def test_build_stt_prompt_truncates_long_context() -> None:
    long_text = "a" * (STT_CONTEXT_MAX_CHARS + 50)
    result = build_stt_prompt("Base.", long_text)
    assert "…" in result
    assert len(result) < len(long_text) + 20
