from __future__ import annotations

STT_CONTEXT_MAX_CHARS = 200


def build_stt_prompt(
    base_prompt: str,
    previous_assistant_message: str | None,
) -> str:
    base = base_prompt.strip()
    previous = (previous_assistant_message or "").strip()
    if not previous:
        return base
    truncated = previous[:STT_CONTEXT_MAX_CHARS]
    if len(previous) > STT_CONTEXT_MAX_CHARS:
        truncated = truncated.rstrip() + "…"
    if base:
        return f"{base}\n\nPrevious: {truncated}"
    return f"Previous: {truncated}"
