from __future__ import annotations

from typing import Any


def assert_event_recorded(
    store,
    *,
    event_name: str,
    user_id: int | None = None,
    feature_key: str | None = None,
) -> dict[str, Any]:
    events, total = store.list_analytics_events(
        event_name=event_name,
        user_id=user_id,
        feature_key=feature_key,
    )
    assert total > 0, f"Expected analytics event {event_name!r}"
    return events[0]


def assert_feature_exposed(store, *, user_id: int, feature_key: str) -> dict[str, Any]:
    event = assert_event_recorded(
        store,
        event_name="feature.exposed",
        user_id=user_id,
        feature_key=feature_key,
    )
    assert event["metadata"]["enabled"] in (True, False)
    return event
