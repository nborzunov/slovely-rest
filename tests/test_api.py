from __future__ import annotations

from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from fastapi.testclient import TestClient


def test_health_no_auth(settings):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] in ("ok", "degraded")


def test_v1_requires_auth(settings):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get("/v1/users/1/access")
    assert r.status_code == 401


def test_v1_access_with_token(settings, store):
    store.upsert_user(1, username="u")
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.get(
        "/v1/users/1/access",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
    )
    assert r.status_code == 200
    assert r.json()["allowed"] is True
