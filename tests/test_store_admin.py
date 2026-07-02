from __future__ import annotations

from datetime import datetime, timedelta, timezone

from chatty_rest.core.store import Store


def test_upsert_user_creates_and_updates(store: Store) -> None:
    user = store.upsert_user(42, username="alice", first_name="Alice")
    assert user.telegram_user_id == 42
    assert user.username == "alice"
    updated = store.upsert_user(42, username="alice2", first_name="Alice")
    assert updated.username == "alice2"


def test_usage_events_and_rate_count(store: Store) -> None:
    store.upsert_user(1)
    store.insert_usage_event(1, "message")
    store.insert_usage_event(1, "voice_message")
    since = datetime.now(timezone.utc) - timedelta(hours=1)
    assert store.count_usage_events_since(1, since) == 2


def test_config_round_trip(store: Store) -> None:
    store.set_config("bot_private", "true")
    assert store.get_config("bot_private") == "true"
    store.set_config("bot_private", "false")
    assert store.get_config("bot_private") == "false"


def test_ban_lifecycle(store: Store) -> None:
    store.upsert_user(99)
    until = datetime.now(timezone.utc) + timedelta(hours=1)
    store.set_ban(99, ban_status="temporary", ban_until=until)
    user = store.get_user(99)
    assert user is not None
    assert user.ban_status == "temporary"
    store.clear_ban(99)
    user = store.get_user(99)
    assert user is not None
    assert user.ban_status == "none"
