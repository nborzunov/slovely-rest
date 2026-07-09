from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from typing import Any

import httpx

from chatty_rest.config import Settings
from chatty_rest.core.store import Store


@dataclass
class CostProviderResult:
    provider: str
    label: str
    status: str
    source: str
    currency_totals: dict[str, Decimal] = field(default_factory=dict)
    message: str = ""
    fetched_at: datetime | None = None

    def to_dict(self) -> dict[str, Any]:
        totals = {
            currency: float(amount)
            for currency, amount in sorted(self.currency_totals.items())
        }
        return {
            "provider": self.provider,
            "label": self.label,
            "status": self.status,
            "source": self.source,
            "currency_totals": totals,
            "message": self.message,
            "fetched_at": self.fetched_at,
        }


def _decimal(value: Any) -> Decimal:
    if value is None:
        return Decimal("0")
    return Decimal(str(value))


def parse_openai_costs(payload: dict[str, Any]) -> dict[str, Decimal]:
    totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    for bucket in payload.get("data", []):
        for result in bucket.get("results", []):
            amount = result.get("amount") or {}
            currency = str(amount.get("currency") or "usd").upper()
            totals[currency] += _decimal(amount.get("value"))
    return dict(totals)


def parse_bigquery_cost_rows(payload: dict[str, Any]) -> dict[str, Decimal]:
    fields = [field["name"] for field in payload.get("schema", {}).get("fields", [])]
    totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    for row in payload.get("rows", []):
        values = {
            fields[index]: cell.get("v")
            for index, cell in enumerate(row.get("f", []))
            if index < len(fields)
        }
        currency = str(values.get("currency") or "USD").upper()
        totals[currency] += _decimal(values.get("cost"))
    return dict(totals)


async def _fetch_openai_costs(
    settings: Settings,
    *,
    start: datetime,
    end: datetime,
) -> CostProviderResult:
    api_key = settings.openai_admin_api_key or settings.openai_api_key
    if not api_key:
        return CostProviderResult(
            provider="openai",
            label="OpenAI",
            status="not_configured",
            source="OpenAI organization costs API",
            message="OPENAI_ADMIN_API_KEY is not configured.",
        )
    params = {
        "start_time": int(start.timestamp()),
        "end_time": int(end.timestamp()),
        "bucket_width": "1d",
    }
    try:
        async with httpx.AsyncClient(timeout=30.0) as client:
            response = await client.get(
                "https://api.openai.com/v1/organization/costs",
                headers={"Authorization": f"Bearer {api_key}"},
                params=params,
            )
            response.raise_for_status()
            totals = parse_openai_costs(response.json())
    except Exception as exc:  # noqa: BLE001
        return CostProviderResult(
            provider="openai",
            label="OpenAI",
            status="error",
            source="OpenAI organization costs API",
            message=str(exc),
        )
    return CostProviderResult(
        provider="openai",
        label="OpenAI",
        status="ok",
        source="OpenAI organization costs API",
        currency_totals=totals,
        fetched_at=datetime.now(timezone.utc),
    )


async def _fetch_gemini_costs(
    settings: Settings,
    *,
    start: datetime,
    end: datetime,
) -> CostProviderResult:
    missing = [
        name
        for name, value in (
            ("GOOGLE_BILLING_PROJECT_ID", settings.google_billing_project_id),
            ("GOOGLE_BILLING_DATASET", settings.google_billing_dataset),
            ("GOOGLE_BILLING_TABLE", settings.google_billing_table),
            ("GOOGLE_BILLING_ACCESS_TOKEN", settings.google_billing_access_token),
        )
        if not value
    ]
    if missing:
        return CostProviderResult(
            provider="gemini",
            label="Gemini / Google",
            status="not_configured",
            source="Google Cloud Billing export to BigQuery",
            message=f"Missing {', '.join(missing)}.",
        )
    table = (
        f"`{settings.google_billing_project_id}."
        f"{settings.google_billing_dataset}.{settings.google_billing_table}`"
    )
    query = f"""
        SELECT SUM(cost) AS cost, currency
        FROM {table}
        WHERE usage_start_time >= TIMESTAMP_SECONDS(@start_time)
          AND usage_start_time < TIMESTAMP_SECONDS(@end_time)
          AND LOWER(service.description) LIKE LOWER(@service_filter)
        GROUP BY currency
    """
    payload = {
        "query": query,
        "useLegacySql": False,
        "parameterMode": "NAMED",
        "queryParameters": [
            {
                "name": "start_time",
                "parameterType": {"type": "INT64"},
                "parameterValue": {"value": str(int(start.timestamp()))},
            },
            {
                "name": "end_time",
                "parameterType": {"type": "INT64"},
                "parameterValue": {"value": str(int(end.timestamp()))},
            },
            {
                "name": "service_filter",
                "parameterType": {"type": "STRING"},
                "parameterValue": {
                    "value": f"%{settings.google_billing_service_filter}%"
                },
            },
        ],
    }
    try:
        async with httpx.AsyncClient(timeout=60.0) as client:
            response = await client.post(
                "https://bigquery.googleapis.com/bigquery/v2/projects/"
                f"{settings.google_billing_project_id}/queries",
                headers={
                    "Authorization": f"Bearer {settings.google_billing_access_token}"
                },
                json=payload,
            )
            response.raise_for_status()
            totals = parse_bigquery_cost_rows(response.json())
    except Exception as exc:  # noqa: BLE001
        return CostProviderResult(
            provider="gemini",
            label="Gemini / Google",
            status="error",
            source="Google Cloud Billing export to BigQuery",
            message=str(exc),
        )
    return CostProviderResult(
        provider="gemini",
        label="Gemini / Google",
        status="ok",
        source="Google Cloud Billing export to BigQuery",
        currency_totals=totals,
        fetched_at=datetime.now(timezone.utc),
    )


async def _fetch_railway_costs(settings: Settings) -> CostProviderResult:
    if not settings.railway_billing_api_token or not settings.railway_billing_graphql_query:
        return CostProviderResult(
            provider="railway",
            label="Railway",
            status="unavailable",
            source="Railway billing console",
            message=(
                "No official exact Railway billing API/query is configured. "
                "Add RAILWAY_BILLING_API_TOKEN and a vetted "
                "RAILWAY_BILLING_GRAPHQL_QUERY once Railway exposes a stable billing query."
            ),
        )
    return CostProviderResult(
        provider="railway",
        label="Railway",
        status="unavailable",
        source="Railway billing console",
        message="Railway exact billing query support is intentionally disabled until the query shape is confirmed.",
    )


def _sum_totals(providers: list[CostProviderResult]) -> dict[str, Decimal]:
    totals: dict[str, Decimal] = defaultdict(lambda: Decimal("0"))
    for provider in providers:
        if provider.status != "ok":
            continue
        for currency, amount in provider.currency_totals.items():
            totals[currency] += amount
    return dict(totals)


def _averages(
    totals: dict[str, Decimal],
    *,
    active_users: int,
    billable_users: int,
    billable_turns: int,
    successful_practice_turns: int,
) -> dict[str, dict[str, float]]:
    return {
        currency: {
            "per_active_user": float(amount / active_users)
            if active_users
            else 0.0,
            "per_billable_user": float(amount / billable_users)
            if billable_users
            else 0.0,
            "per_billable_turn": float(amount / billable_turns)
            if billable_turns
            else 0.0,
            "per_successful_practice_turn": float(amount / successful_practice_turns)
            if successful_practice_turns
            else 0.0,
        }
        for currency, amount in sorted(totals.items())
    }


async def build_cost_report(
    settings: Settings,
    store: Store,
    *,
    days: int,
) -> dict[str, Any]:
    days = max(1, min(days, 365))
    end = datetime.now(timezone.utc)
    start = end - timedelta(days=days)
    providers = [
        await _fetch_openai_costs(settings, start=start, end=end),
        await _fetch_gemini_costs(settings, start=start, end=end),
        await _fetch_railway_costs(settings),
    ]
    totals = _sum_totals(providers)
    active_users = store.count_active_users(days)
    billable_users = store.count_billable_users(days)
    billable_turns = store.count_billable_turns(days)
    successful_practice_turns = store.count_successful_practice_turns(days)
    return {
        "days": days,
        "period_start": start,
        "period_end": end,
        "active_users": active_users,
        "billable_users": billable_users,
        "billable_turns": billable_turns,
        "successful_practice_turns": successful_practice_turns,
        "currency_totals": {
            currency: float(amount) for currency, amount in sorted(totals.items())
        },
        "averages": _averages(
            totals,
            active_users=active_users,
            billable_users=billable_users,
            billable_turns=billable_turns,
            successful_practice_turns=successful_practice_turns,
        ),
        "providers": [provider.to_dict() for provider in providers],
    }
