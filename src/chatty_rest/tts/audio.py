from __future__ import annotations

import io

from pydub import AudioSegment


def mp3_to_ogg_opus(mp3_bytes: bytes) -> bytes:
    audio = AudioSegment.from_file(io.BytesIO(mp3_bytes), format="mp3")
    buffer = io.BytesIO()
    audio.export(buffer, format="ogg", codec="libopus")
    return buffer.getvalue()
