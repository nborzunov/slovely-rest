from __future__ import annotations

import logging

from chatty_rest.audio_storage import cleanup_expired_audio, create_temporary_audio_store
from chatty_rest.config import Settings

logger = logging.getLogger(__name__)


def main() -> None:
    settings = Settings.from_env()
    store = create_temporary_audio_store(settings)
    if store is None:
        logger.info("Temporary audio storage is disabled")
        return
    deleted = cleanup_expired_audio(store, settings.audio_storage_retention_hours)
    logger.info("Temporary audio cleanup complete deleted=%s", deleted)


if __name__ == "__main__":
    main()
