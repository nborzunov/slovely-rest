from __future__ import annotations

import hmac
import hashlib
import time
from chatty_rest.api.app import create_app
from chatty_rest.main import build_state
from fastapi.testclient import TestClient
from chatty_rest.auth.tokens import issue_access_token


def test_telegram_service_auth_requires_static_token(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.post(
        "/v1/auth/telegram-service",
        json={"telegram_id": 12345, "username": "testuser", "first_name": "Test"},
    )
    assert r.status_code == 401


def test_telegram_service_auth_success(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    r = client.post(
        "/v1/auth/telegram-service",
        headers={"Authorization": f"Bearer {settings.telegram_rest_api_token}"},
        json={"telegram_id": 12345, "username": "testuser", "first_name": "Test"},
    )
    assert r.status_code == 200
    user_id = r.json()["user_id"]
    assert isinstance(user_id, int)

    user = store.get_user(user_id)
    assert user is not None
    assert user.username == "testuser"
    assert user.first_name == "Test"


def test_telegram_login_widget_auth(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))

    # Generate valid signature
    bot_token = settings.telegram_bot_token or "dummy-bot-token"
    auth_date = int(time.time())
    data = {
        "id": "12345",
        "first_name": "Test",
        "username": "testuser",
        "auth_date": str(auth_date),
    }
    check_params = []
    for k, v in sorted(data.items()):
        check_params.append(f"{k}={v}")
    data_check_string = "\n".join(check_params)
    secret_key = hashlib.sha256(bot_token.encode()).digest()
    hash_val = hmac.new(secret_key, data_check_string.encode(), hashlib.sha256).hexdigest()
    data["hash"] = hash_val

    # Request login
    r = client.post("/v1/auth/telegram", json=data)
    assert r.status_code == 200
    body = r.json()
    assert "access_token" in body
    assert "refresh_token" in body

    # Check cookies
    assert "refresh_token" in r.cookies

    # Test accessing a JWT protected endpoint
    access_token = body["access_token"]
    me_resp = client.get(
        "/v1/users/me",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert me_resp.status_code == 200
    assert me_resp.json()["user_id"] is not None
    assert "telegram" in me_resp.json()["linked_providers"]


def test_google_login_auth(settings, store, monkeypatch):
    state = build_state(settings)
    client = TestClient(create_app(state))

    mock_payload = {
        "sub": "google-sub-123",
        "email": "test@google.com",
        "given_name": "GoogleUser",
    }

    # Mock verify_google_token
    def mock_verify(*args, **kwargs):
        return mock_payload

    monkeypatch.setattr("chatty_rest.auth.google_verify.verify_google_token", mock_verify)

    r = client.post("/v1/auth/google", json={"id_token": "mock-google-token"})
    assert r.status_code == 200
    body = r.json()
    assert "access_token" in body
    assert "refresh_token" in body

    access_token = body["access_token"]
    me_resp = client.get(
        "/v1/users/me",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert me_resp.status_code == 200
    assert "google" in me_resp.json()["linked_providers"]


def test_refresh_token_rotation(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))

    # Seed a user
    user_id = store.resolve_or_create_identity("telegram", "123", "u", "f")

    # Issue refresh token directly via tokens helper
    from chatty_rest.auth.tokens import issue_refresh_token
    token = issue_refresh_token(user_id, None)

    # Refresh
    r = client.post("/v1/auth/refresh", json={"refresh_token": token})
    assert r.status_code == 200
    body = r.json()
    assert "access_token" in body
    assert "refresh_token" in body

    # Second refresh with old token should fail (rotated/revoked)
    r2 = client.post("/v1/auth/refresh", json={"refresh_token": token})
    assert r2.status_code == 401


def test_link_identity_and_merge(settings, store, monkeypatch):
    state = build_state(settings)
    client = TestClient(create_app(state))

    # Create primary user (Telegram identity)
    primary_id = store.resolve_or_create_identity("telegram", "999", "primary_tele", "P")
    # Create secondary user (Google identity)
    secondary_id = store.resolve_or_create_identity("google", "g-999", "secondary_goog", "S")

    # Insert chat turns for both users
    store.insert_chat_turn(primary_id, "text", "hello", "hi", source_platform="telegram")
    store.insert_chat_turn(secondary_id, "text", "second-hello", "second-hi", source_platform="web")

    # Authenticate as primary user
    access_token = issue_access_token(primary_id, settings.jwt_secret, settings.jwt_algorithm)

    # Link the google provider of the secondary user to the primary user
    monkeypatch.setattr(
        "chatty_rest.auth.google_verify.verify_google_token",
        lambda *_args: {"sub": "g-999", "email": "linked@example.test"},
    )
    r = client.post(
        "/v1/auth/link",
        headers={"Authorization": f"Bearer {access_token}"},
        json={"provider": "google", "id_token": "verified-google-token"},
    )
    assert r.status_code == 200

    # Primary user should now have both providers linked
    me_resp = client.get(
        "/v1/users/me",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert me_resp.status_code == 200
    providers = me_resp.json()["linked_providers"]
    assert "telegram" in providers
    assert "google" in providers

    # Check history of primary user: it should have both turns merged
    history_resp = client.get(
        "/v1/users/me/history",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    assert history_resp.status_code == 200
    turns = history_resp.json()["turns"]
    assert len(turns) == 2
    user_contents = {turn["user_content"] for turn in turns}
    assert "hello" in user_contents
    assert "second-hello" in user_contents
    assert {turn["source_platform"] for turn in turns} == {"telegram", "web"}

    # The secondary user record should have been deleted from DB
    assert store.get_user(secondary_id) is None


def test_web_settings_are_scoped_to_authenticated_internal_user(settings, store):
    state = build_state(settings)
    client = TestClient(create_app(state))
    user_id = store.resolve_or_create_identity("telegram", "shared-42", "learner", "Learner")
    token = issue_access_token(user_id, settings.jwt_secret, settings.jwt_algorithm)

    response = client.patch(
        "/v1/me/settings",
        headers={"Authorization": f"Bearer {token}"},
        json={"level": "advanced", "ui_lang": "sl"},
    )

    assert response.status_code == 200
    assert response.json()["user_id"] == user_id
    assert store.get_settings(user_id).level == "advanced"
    assert store.get_settings(user_id).ui_lang == "sl"
