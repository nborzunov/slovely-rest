from __future__ import annotations

import pytest

from chatty_rest.config import Settings
from chatty_rest.core.access_control import AccessControlService
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store


@pytest.fixture
def runtime_config(store: Store, settings: Settings) -> RuntimeConfig:
    return RuntimeConfig(store, settings, cache_ttl_seconds=0)


@pytest.fixture
def access_control(
    store: Store, runtime_config: RuntimeConfig
) -> AccessControlService:
    return AccessControlService(store, runtime_config)


def test_banned_user_blocked(
    store: Store, access_control: AccessControlService
) -> None:
    user = store.upsert_user(1)
    store.set_ban(1, ban_status="permanent")
    user = store.get_user(1)
    assert user is not None
    result = access_control.check_billable(user)
    assert not result.allowed
    assert result.reason == "banned"


def test_private_mode_blocks_non_admin(
    store: Store, access_control: AccessControlService, runtime_config: RuntimeConfig
) -> None:
    store.set_config("bot_private", "true")
    runtime_config.invalidate()
    user = store.upsert_user(2)
    result = access_control.check_general(user)
    assert not result.allowed
    assert result.reason == "private"


def test_admin_bypasses_private_mode(
    store: Store, runtime_config: RuntimeConfig
) -> None:
    store.set_config("admin_telegram_ids", "77")
    store.set_config("bot_private", "true")
    runtime_config.invalidate()
    access = AccessControlService(store, runtime_config)
    user = store.upsert_user(77)
    result = access.check_general(user)
    assert result.allowed


def test_rate_limit_and_reset_time(
    store: Store, access_control: AccessControlService, runtime_config: RuntimeConfig
) -> None:
    store.set_config("rate_limit_short_count", "2")
    store.set_config("rate_limit_short_hours", "12")
    runtime_config.invalidate()
    store.upsert_user(3)
    store.insert_usage_event(3, "message")
    store.insert_usage_event(3, "message")
    user = store.get_user(3)
    assert user is not None
    result = access_control.check_billable(user)
    assert not result.allowed
    assert result.reason == "rate_limited"
    assert result.reset_at is not None
