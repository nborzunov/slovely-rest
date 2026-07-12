from __future__ import annotations

import json
from typing import Any

import httpx
from jose import jwt, JWTError

GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"


def _get_google_jwks(redis_client) -> dict[str, Any]:
    if redis_client is not None:
        cached = redis_client.get("chatty:google:jwks")
        if cached is not None:
            try:
                return json.loads(cached)
            except Exception:  # noqa: BLE001
                pass

    response = httpx.get(GOOGLE_CERTS_URL, timeout=10.0)
    if response.status_code != 200:
        raise ValueError("Failed to fetch Google JWKs")

    jwks = response.json()
    ttl = 3600  # Default fallback
    cache_control = response.headers.get("cache-control", "")
    for part in cache_control.split(","):
        part = part.strip().lower()
        if part.startswith("max-age="):
            try:
                ttl = int(part[len("max-age=") :])
            except ValueError:
                pass

    if redis_client is not None:
        try:
            redis_client.setex("chatty:google:jwks", ttl, json.dumps(jwks))
        except Exception:  # noqa: BLE001
            pass

    return jwks


def verify_google_token(
    id_token: str, google_client_id: str, redis_client
) -> dict[str, Any]:
    jwks = _get_google_jwks(redis_client)
    # google id_token issuer is either accounts.google.com or https://accounts.google.com
    issuers = ["https://accounts.google.com", "accounts.google.com"]
    for issuer in issuers:
        try:
            return jwt.decode(
                id_token,
                jwks,
                algorithms=["RS256"],
                audience=google_client_id,
                issuer=issuer,
            )
        except JWTError:
            continue
    raise ValueError("Invalid Google id_token")
