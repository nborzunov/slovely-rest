from __future__ import annotations

import os
from pathlib import Path

from alembic import command
from alembic.config import Config

from chatty_rest.config import _normalize_database_url


def _sqlalchemy_url(database_url: str) -> str:
    url = _normalize_database_url(database_url)
    if url.startswith("postgresql://"):
        return "postgresql+psycopg://" + url[len("postgresql://") :]
    return url


def alembic_config(database_url: str | None = None) -> Config:
    root = Path(__file__).resolve().parents[2]
    cfg = Config(str(root / "alembic.ini"))
    url = database_url or os.environ.get("DATABASE_URL", "")
    if not url:
        raise RuntimeError("DATABASE_URL is required for migrations")
    cfg.set_main_option("sqlalchemy.url", _sqlalchemy_url(url))
    return cfg


def upgrade_head(database_url: str | None = None) -> None:
    command.upgrade(alembic_config(database_url), "head")
