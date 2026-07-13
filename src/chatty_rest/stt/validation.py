from __future__ import annotations

import json
import re
from typing import Any


_CYRILLIC_RE = re.compile(r"[\u0400-\u04FF]")
_TRANSCRIPT_LABEL_RE = re.compile(
    r"^\s*(transcription|prepis|transkript)\s*:\s*",
    re.IGNORECASE,
)
_MARKDOWN_RE = re.compile(r"[*#`]")


def contains_cyrillic(text: str) -> bool:
    return bool(_CYRILLIC_RE.search(text))


def looks_like_explanatory_stt_response(text: str) -> bool:
    lowered = text.lower()
    signals = (
        "english translation:",
        "grammar & vocabulary breakdown:",
        "your transcription is perfectly correct",
        "here is a quick breakdown",
        "great job!",
        "let me know if you have more audio clips",
    )
    if any(signal in lowered for signal in signals):
        return True
    if "\n" in text and (_MARKDOWN_RE.search(text) or ":" in text):
        return True
    return False


def extract_transcript_from_json_response(text: str) -> str | None:
    try:
        payload = json.loads(text)
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict):
        return None
    transcript = payload.get("transcript")
    if isinstance(transcript, str):
        return transcript.strip()
    return None


def normalize_transcript_text(text: str) -> str:
    normalized = text.strip().strip("\"'")
    normalized = _TRANSCRIPT_LABEL_RE.sub("", normalized)
    return normalized.strip()
