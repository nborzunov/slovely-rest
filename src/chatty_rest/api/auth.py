from __future__ import annotations

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from chatty_rest.api.deps import AppState, get_state
from chatty_rest.auth.tokens import verify_access_token

_bearer = HTTPBearer(auto_error=False)


def require_api_token(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    state: AppState = Depends(get_state),
    request: Request = None,
) -> None:
    if credentials is None or credentials.scheme.lower() != "bearer":
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized")
    
    token = credentials.credentials
    
    # 1. Static service token (takes precedence)
    scope = _scope_for_token(token, state)
    if scope is not None:
        if request is not None:
            request.state.token_scope = scope
        path = request.url.path if request is not None else ""
        if scope == "telegram" and (path.startswith("/v1/admin") or path.startswith("/v1/config")):
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Forbidden")
        return

    # 2. JWT web token
    try:
        user_id = verify_access_token(
            token,
            state.settings.jwt_secret,
            state.settings.jwt_algorithm,
        )
        if request is not None:
            request.state.user_id = user_id
            request.state.token_scope = "web"
        return
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED, detail="Unauthorized"
        ) from exc


def require_web_auth(request: Request) -> int:
    scope = getattr(request.state, "token_scope", None)
    if scope != "web":
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Unauthorized: JWT required",
        )
    return getattr(request.state, "user_id")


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
