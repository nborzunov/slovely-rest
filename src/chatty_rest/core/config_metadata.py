from __future__ import annotations

from typing import Any

SECRET_CONFIG_KEYS = frozenset(
    {
        "ADMIN_PASSWORD_HASH",
        "ADMIN_SESSION_SECRET",
        "CHATTY_REST_API_TOKEN",
        "DATABASE_URL",
        "GEMINI_API_KEY",
        "GOOGLE_BILLING_ACCESS_TOKEN",
        "OPENAI_API_KEY",
        "OPENAI_ADMIN_API_KEY",
        "RAILWAY_BILLING_API_TOKEN",
        "REST_API_TOKEN",
        "TELEGRAM_BOT_TOKEN",
    }
)


def validate_config_value(metadata: dict[str, Any], value: str) -> str:
    if metadata.get("is_secret") or metadata.get("is_static_wiring"):
        raise ValueError(f"Config key is not admin-editable: {metadata['key']}")
    if not metadata.get("admin_editable", False):
        raise ValueError(f"Config key is not admin-editable: {metadata['key']}")

    value_type = metadata.get("value_type", "string")
    validation = metadata.get("validation") or {}
    raw = value.strip() if value_type != "text" else value

    if value_type == "boolean":
        if raw.lower() not in {"true", "false", "1", "0", "yes", "no", "on", "off"}:
            raise ValueError(f"Invalid boolean for {metadata['key']}")
        return "true" if raw.lower() in {"true", "1", "yes", "on"} else "false"
    if value_type == "integer":
        parsed = int(raw)
        _validate_numeric_bounds(metadata["key"], parsed, validation)
        return str(parsed)
    if value_type == "float":
        parsed = float(raw)
        _validate_numeric_bounds(metadata["key"], parsed, validation)
        return str(parsed)
    if value_type == "csv_ints":
        if not raw:
            return ""
        parts = [part.strip() for part in raw.split(",") if part.strip()]
        parsed = [str(int(part)) for part in parts]
        return ",".join(parsed)
    if value_type == "enum":
        choices = set(validation.get("choices") or [])
        if choices and raw not in choices:
            raise ValueError(f"Invalid choice for {metadata['key']}: {raw}")
        return raw
    if value_type in {"string", "text", "json"}:
        return value
    raise ValueError(f"Unsupported config type for {metadata['key']}: {value_type}")


def _validate_numeric_bounds(key: str, value: int | float, validation: dict[str, Any]) -> None:
    min_value = validation.get("min")
    max_value = validation.get("max")
    if min_value is not None and value < min_value:
        raise ValueError(f"{key} must be >= {min_value}")
    if max_value is not None and value > max_value:
        raise ValueError(f"{key} must be <= {max_value}")
