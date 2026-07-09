from __future__ import annotations

from chatty_rest.api.openapi_export import export_openapi


def test_export_openapi_has_v1_paths() -> None:
    schema = export_openapi()
    paths = schema.get("paths", {})
    assert "/health" in paths
    assert "/ready" in paths
    assert "/v1/messages" in paths
    assert "/v1/voice/transcribe" in paths
    assert "/v1/analytics/events" in paths
    assert "/v1/admin/analytics/events" in paths
    assert "/v1/admin/costs" in paths
    assert "/v1/features/{feature_key}/evaluate" in paths
    assert "/v1/features/{feature_key}/exposures" in paths
    assert "/v1/admin/feature-flags" in paths
    assert "/v1/admin/feature-flags/{feature_key}" in paths
    assert "/v1/admin/feature-flags/{feature_key}/archive" in paths
    assert "/v1/admin/feature-flags/{feature_key}/overrides" in paths
    assert "/v1/admin/experiments" in paths
    assert "/v1/admin/experiments/{experiment_key}" in paths
    assert "/v1/admin/experiments/{experiment_key}/variants" in paths
    assert "/v1/admin/experiments/{experiment_key}/variants/{variant_key}" in paths
    assert "/v1/admin/experiments/{experiment_key}/report" in paths
    assert "/v1/config/metadata" in paths
    assert "/v1/admin/audit-log" in paths
    assert "/v1/admin/ops/readiness" in paths
    assert "/v1/admin/ops/health" in paths
    assert "/v1/admin/ops/request-trace" in paths
    assert "ReadinessResponse" in schema["components"]["schemas"]
    assert "RequestTraceResponse" in schema["components"]["schemas"]
    assert schema["info"]["title"] == "Chatty REST API"
