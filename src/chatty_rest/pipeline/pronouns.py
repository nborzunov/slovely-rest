from __future__ import annotations

from chatty_rest.constants import Pronouns


def pronouns_instruction(pronouns: Pronouns) -> str:
    instructions = {
        "he": (
            "  Use masculine forms when addressing or referring to the learner "
            "(e.g. utrujen, rad, šel)."
        ),
        "she": (
            "  Use feminine forms when addressing or referring to the learner "
            "(e.g. utrujena, rada, šla)."
        ),
        "they": (
            "  Use gender-neutral wording when addressing or referring to the learner; "
            "avoid masculine/feminine adjectives and participles where natural."
        ),
    }
    return instructions[pronouns]


def format_previous_assistant_message(previous_assistant_message: str | None) -> str:
    if not previous_assistant_message or not previous_assistant_message.strip():
        return "(none)"
    return previous_assistant_message.strip()
