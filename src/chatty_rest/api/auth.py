from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from chatty_rest.api.deps import AppState, get_state

_bearer = HTTPBearer(auto_error=False)


def require_api_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    state: AppState = Depends(get_state),
    request: Request = None,
) -> None:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    scope = _scope_for_token(credentials.credentials, state)
    if scope is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    path = request.url.path if request is not None else ""
    if scope == "telegram" and (path.startswith("/v1/admin") or path.startswith("/v1/config")):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")


def _scope_for_token(token: str, state: AppState) -> str | None:
    settings = state.settings
    if token == settings.rest_api_token:
        return "legacy"
    for candidate, scope in (
        (settings.telegram_rest_api_token, "telegram"),
        (settings.admin_rest_api_token, "admin"),
        (settings.worker_rest_api_token, "worker"),
    ):
        if candidate and token == candidate:
            return scope
    return None
