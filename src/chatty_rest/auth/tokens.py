from __future__ import annotations

import secrets
import time
from datetime import datetime, timedelta, timezone
from jose import jwt, JWTError

# In-memory store fallback for environments where Redis is not configured
_fallback_store: dict[str, tuple[str, float]] = {}


def issue_access_token(user_id: int, secret: str, algorithm: str = "HS256") -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id),
        "iat": now,
        "exp": now + timedelta(minutes=15),
        "scope": "web",
    }
    return jwt.encode(payload, secret, algorithm=algorithm)


def issue_refresh_token(user_id: int, redis_client) -> str:
    token = secrets.token_urlsafe(32)
    key = f"chatty:refresh:{token}"
    if redis_client is not None:
        redis_client.setex(key, 30 * 24 * 3600, str(user_id))
    else:
        _fallback_store[key] = (str(user_id), time.time() + 30 * 24 * 3600)
    return token


def verify_access_token(token: str, secret: str, algorithm: str = "HS256") -> int:
    try:
        payload = jwt.decode(token, secret, algorithms=[algorithm])
        if payload.get("scope") != "web":
            raise JWTError("Invalid scope")
        user_id = payload.get("sub")
        if user_id is None:
            raise JWTError("Missing sub claim")
        return int(user_id)
    except (JWTError, ValueError) as exc:
        raise ValueError("Invalid token") from exc


def refresh_access_token(
    refresh_token: str, redis_client, secret: str, algorithm: str = "HS256"
) -> tuple[str, str]:
    key = f"chatty:refresh:{refresh_token}"
    user_id_str = None
    if redis_client is not None:
        user_id_str = redis_client.get(key)
    else:
        val = _fallback_store.get(key)
        if val is not None:
            user_id_str, expiry = val
            if time.time() > expiry:
                del _fallback_store[key]
                user_id_str = None

    if user_id_str is None:
        raise ValueError("Invalid refresh token")

    user_id = int(user_id_str)
    # Revoke old refresh token (rotate)
    if redis_client is not None:
        redis_client.delete(key)
    else:
        _fallback_store.pop(key, None)

    # Issue new pair
    new_access = issue_access_token(user_id, secret, algorithm)
    new_refresh = issue_refresh_token(user_id, redis_client)
    return new_access, new_refresh


def revoke_refresh_token(refresh_token: str, redis_client) -> None:
    key = f"chatty:refresh:{refresh_token}"
    if redis_client is not None:
        redis_client.delete(key)
    else:
        _fallback_store.pop(key, None)
