from __future__ import annotations

from datetime import datetime, timezone

from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from fastapi.testclient import TestClient


def test_admin_event_query_limit_is_bounded(settings, store) -> None:
    for index in range(250):
        store.insert_analytics_event(
            event_name="message.sent",
            occurred_at=datetime.now(timezone.utc),
            source_service="chatty-rest",
            user_id=index,
            metadata={"input_source": "text", "record_usage": True},
        )

    state = build_state(settings)
    client = TestClient(create_app(state))
    response = client.get(
        "/v1/admin/analytics/events",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        params={"limit": 500},
    )

    assert response.status_code == 200
    assert response.json()["total"] == 250
    assert len(response.json()["events"]) == 200
