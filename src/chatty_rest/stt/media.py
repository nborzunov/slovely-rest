from __future__ import annotations

import mimetypes
from pathlib import Path


def resolve_audio_upload_metadata(
    *,
    filename: str | None,
    content_type: str | None,
    default_filename: str = "audio.ogg",
    default_content_type: str = "audio/ogg",
) -> tuple[str, str]:
    normalized_filename = filename or default_filename
    normalized_content_type = content_type or _guess_content_type(normalized_filename) or default_content_type
    return normalized_filename, normalized_content_type


def _guess_content_type(filename: str) -> str | None:
    guessed, _ = mimetypes.guess_type(Path(filename).name)
    return guessed
