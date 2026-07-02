from __future__ import annotations

from chatty_rest.api.openapi_export import export_openapi


def test_export_openapi_has_v1_paths() -> None:
    schema = export_openapi()
    paths = schema.get("paths", {})
    assert "/health" in paths
    assert "/v1/messages" in paths
    assert "/v1/voice/transcribe" in paths
    assert schema["info"]["title"] == "Chatty REST API"
