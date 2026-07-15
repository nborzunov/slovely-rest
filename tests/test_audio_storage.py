from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from chatty_rest.audio_storage import InMemoryAudioStore, cleanup_expired_audio


def test_in_memory_audio_lifecycle() -> None:
    store = InMemoryAudioStore()
    saved = store.put(b"voice", "audio/ogg")

    assert "voice" not in saved.key
    assert store.get(saved.key) == b"voice"

    store.delete(saved.key)
    with pytest.raises(KeyError):
        store.get(saved.key)


def test_cleanup_removes_only_expired_audio() -> None:
    store = InMemoryAudioStore()
    stale = store.put(b"old", "audio/ogg")
    fresh = store.put(b"new", "audio/ogg")
    store._objects[stale.key] = (b"old", datetime.now(timezone.utc) - timedelta(hours=25))

    assert cleanup_expired_audio(store, 24) == 1
    assert store.get(fresh.key) == b"new"
    with pytest.raises(KeyError):
        store.get(stale.key)


def test_retention_cannot_exceed_24_hours() -> None:
    with pytest.raises(ValueError):
        cleanup_expired_audio(InMemoryAudioStore(), 25)
