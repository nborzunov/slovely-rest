from __future__ import annotations

import argparse

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.db.migrate import upgrade_head


def main() -> None:
    parser = argparse.ArgumentParser(description="Rebuild Chatty analytics rollups.")
    parser.add_argument("--days", type=int, default=30)
    args = parser.parse_args()

    settings = Settings.from_env()
    upgrade_head(settings.database_url)
    store = Store(
        settings.database_url,
        history_limit=settings.history_limit,
        admin_telegram_ids=settings.admin_telegram_ids,
        pool_min_size=settings.database_pool_min_size,
        pool_max_size=settings.database_pool_max_size,
    )
    try:
        store.rebuild_analytics_rollups(days=args.days)
    finally:
        store.close()


if __name__ == "__main__":
    main()
