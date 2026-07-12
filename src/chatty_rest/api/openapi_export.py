from __future__ import annotations

from unittest.mock import MagicMock

from chatty_rest.api.app import create_app
from chatty_rest.api.deps import AppState


def export_openapi() -> dict:
    state = MagicMock(spec=AppState)
    state.settings = MagicMock()
    state.settings.allowed_origins = []
    app = create_app(state)
    return app.openapi()
