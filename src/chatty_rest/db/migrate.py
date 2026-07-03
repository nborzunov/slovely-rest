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


def _alembic_root() -> Path:
    here = Path(__file__).resolve()
    seen: set[Path] = set()
    for candidate in (
        Path("/app"),
        here.parents[1],
        Path.cwd(),
        here.parents[3],
    ):
        root = candidate.resolve()
        if root in seen:
            continue
        seen.add(root)
        if (root / "alembic.ini").is_file() and (root / "alembic").is_dir():
            return root
    raise RuntimeError(
        "Alembic configuration not found. Expected alembic.ini and alembic/ "
        "under /app, the installed package, the working directory, or the project root."
    )


def alembic_config(database_url: str | None = None) -> Config:
    root = _alembic_root()
    cfg = Config(str(root / "alembic.ini"))
    url = database_url or os.environ.get("DATABASE_URL", "")
    if not url:
        raise RuntimeError("DATABASE_URL is required for migrations")
    cfg.set_main_option("sqlalchemy.url", _sqlalchemy_url(url))
    return cfg


def upgrade_head(database_url: str | None = None) -> None:
    command.upgrade(alembic_config(database_url), "head")
