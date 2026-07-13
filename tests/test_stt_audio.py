from __future__ import annotations

from chatty_rest.stt.audio import _detect_audio_format


def test_detect_audio_format_from_content_type() -> None:
    assert _detect_audio_format(filename=None, content_type="audio/mpeg") == "mp3"
    assert _detect_audio_format(filename=None, content_type="audio/ogg") == "ogg"
    assert _detect_audio_format(filename=None, content_type="audio/wav") == "wav"


def test_detect_audio_format_from_filename() -> None:
    assert _detect_audio_format(filename="sample.mp3", content_type=None) == "mp3"
    assert _detect_audio_format(filename="sample.ogg", content_type=None) == "ogg"
    assert _detect_audio_format(filename="sample.wav", content_type=None) == "wav"
