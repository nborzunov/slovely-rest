from __future__ import annotations

import hashlib
import hmac
import time
from typing import Any


def verify_telegram_login(data: dict[str, Any], bot_token: str) -> bool:
    if "hash" not in data or "auth_date" not in data:
        return False

    try:
        auth_date = int(data["auth_date"])
    except ValueError:
        return False

    now = int(time.time())
    if now - auth_date > 300:
        return False

    # Construct the data-check-string
    # Sort alphabetically, omit 'hash', include non-null values
    check_params = []
    for k, v in sorted(data.items()):
        if k != "hash" and v is not None:
            check_params.append(f"{k}={v}")
    data_check_string = "\n".join(check_params)

    # Secret key is SHA256 of bot token
    secret_key = hashlib.sha256(bot_token.encode()).digest()

    # Expected hash is HMAC-SHA256 of data-check-string with secret key
    expected_hash = hmac.new(
        secret_key,
        data_check_string.encode(),
        hashlib.sha256,
    ).hexdigest()

    return hmac.compare_digest(expected_hash, data["hash"])
