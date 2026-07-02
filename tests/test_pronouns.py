from __future__ import annotations

import pytest

from chatty_rest.pipeline.pronouns import format_previous_assistant_message, pronouns_instruction


def test_pronouns_instruction_all_values() -> None:
    for value in ("he", "she", "they"):
        text = pronouns_instruction(value)  # type: ignore[arg-type]
        assert text.strip()


def test_format_previous_assistant_message_empty() -> None:
    assert format_previous_assistant_message(None) == "(none)"
    assert format_previous_assistant_message("   ") == "(none)"


def test_format_previous_assistant_message_trimmed() -> None:
    assert format_previous_assistant_message("  Živjo!  ") == "Živjo!"
