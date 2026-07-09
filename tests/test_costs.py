from __future__ import annotations

from decimal import Decimal

from chatty_rest.core.costs import parse_bigquery_cost_rows, parse_openai_costs


def test_parse_openai_costs_sums_bucket_results() -> None:
    payload = {
        "data": [
            {
                "results": [
                    {"amount": {"value": 1.25, "currency": "usd"}},
                    {"amount": {"value": "2.75", "currency": "USD"}},
                ]
            },
            {"results": [{"amount": {"value": 3, "currency": "eur"}}]},
        ]
    }

    totals = parse_openai_costs(payload)

    assert totals["USD"] == Decimal("4.00")
    assert totals["EUR"] == Decimal("3")


def test_parse_bigquery_cost_rows_sums_currency_rows() -> None:
    payload = {
        "schema": {"fields": [{"name": "cost"}, {"name": "currency"}]},
        "rows": [
            {"f": [{"v": "1.20"}, {"v": "USD"}]},
            {"f": [{"v": "2.30"}, {"v": "USD"}]},
        ],
    }

    totals = parse_bigquery_cost_rows(payload)

    assert totals["USD"] == Decimal("3.50")
