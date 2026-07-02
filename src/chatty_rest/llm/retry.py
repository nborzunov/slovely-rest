from __future__ import annotations

_TRANSIENT_MARKERS = (
    "503",
    "429",
    "UNAVAILABLE",
    "RESOURCE_EXHAUSTED",
    "RATE_LIMIT",
    "OVERLOADED",
    "HIGH DEMAND",
    "TIMEOUT",
    "TIMED OUT",
    "SERVERERROR",
    "INTERNAL",
)


def is_transient_llm_error(exc: BaseException) -> bool:
    message = f"{type(exc).__name__}: {exc}".upper()
    return any(marker in message for marker in _TRANSIENT_MARKERS)
