from __future__ import annotations

from chatty_rest.db.migrate import alembic_config


def test_alembic_config_has_script_location() -> None:
    cfg = alembic_config("postgresql://chatty:chatty@localhost:5432/chatty")
    assert cfg.get_main_option("script_location")
