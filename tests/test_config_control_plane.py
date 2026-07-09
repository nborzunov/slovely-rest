from __future__ import annotations

from chatty_rest.api.app import create_app
from chatty_rest.core.config_metadata import validate_config_value
from chatty_rest.main import build_state
from fastapi.testclient import TestClient


def test_validate_config_value_normalizes_boolean() -> None:
    value = validate_config_value(
        {
            "key": "bot_private",
            "value_type": "boolean",
            "validation": {},
            "admin_editable": True,
            "is_secret": False,
            "is_static_wiring": False,
        },
        "yes",
    )
    assert value == "true"


def test_validate_config_value_rejects_out_of_range_number() -> None:
    try:
        validate_config_value(
            {
                "key": "correction_temperature",
                "value_type": "float",
                "validation": {"min": 0, "max": 2},
                "admin_editable": True,
                "is_secret": False,
                "is_static_wiring": False,
            },
            "3",
        )
    except ValueError as exc:
        assert "must be <=" in str(exc)
    else:
        raise AssertionError("Expected out-of-range config value to fail")


def test_config_metadata_and_audit_api(settings, store) -> None:
    state = build_state(settings)
    client = TestClient(create_app(state))
    headers = {"Authorization": f"Bearer {settings.rest_api_token}"}

    metadata = client.get("/v1/config/metadata", headers=headers)
    update = client.put(
        "/v1/config",
        headers=headers,
        json={"values": {"bot_private": "yes"}},
    )
    audit = client.get(
        "/v1/admin/audit-log",
        headers=headers,
        params={"target_type": "config", "target_key": "bot_private"},
    )

    assert metadata.status_code == 200
    assert any(item["key"] == "bot_private" for item in metadata.json()["items"])
    assert update.status_code == 200
    assert update.json()["bot_private"] == "true"
    assert audit.status_code == 200
    assert audit.json()["total"] == 1
    assert audit.json()["entries"][0]["action"] == "config.updated"


def test_config_api_rejects_secret_key(settings, store) -> None:
    state = build_state(settings)
    client = TestClient(create_app(state))
    response = client.put(
        "/v1/config",
        headers={"Authorization": f"Bearer {settings.rest_api_token}"},
        json={"values": {"OPENAI_API_KEY": "secret"}},
    )
    assert response.status_code == 400
