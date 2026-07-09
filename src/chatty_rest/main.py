from __future__ import annotations

import logging
from contextlib import asynccontextmanager

import uvicorn

from chatty_rest.api.app import create_app
from chatty_rest.api.deps import AppState
from chatty_rest.config import Settings
from chatty_rest.db.migrate import upgrade_head
from chatty_rest.core.access_control import AccessControlService
from chatty_rest.core.analytics import AnalyticsEventTracker
from chatty_rest.core.message_service import MessageService
from chatty_rest.core.redis_rate_limit import try_create_rate_limiter
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.rollouts import FeatureRolloutService
from chatty_rest.core.settings_service import SettingsService
from chatty_rest.core.store import Store
from chatty_rest.i18n.translator import Translator
from chatty_rest.llm.factory import create_provider
from chatty_rest.stt.factory import create_stt_provider
from chatty_rest.tts.factory import create_tts_provider

logging.basicConfig(
    format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
    level=logging.INFO,
)
logger = logging.getLogger(__name__)


def build_state(settings: Settings) -> AppState:
    store = Store(
        settings.database_url,
        history_limit=settings.history_limit,
        admin_telegram_ids=settings.admin_telegram_ids,
        pool_min_size=settings.database_pool_min_size,
        pool_max_size=settings.database_pool_max_size,
    )
    store.seed_config_defaults()
    store.backfill_users()
    runtime_config = RuntimeConfig(store, settings)
    translator = Translator(settings.locales_dir)
    llm_provider = create_provider(settings, store, runtime_config)
    stt_provider = create_stt_provider(settings, store, runtime_config)
    tts_provider = create_tts_provider(settings, store, runtime_config)
    settings_service = SettingsService(store, translator)
    message_service = MessageService(
        settings, store, llm_provider, tts_provider, runtime_config
    )
    access_control = AccessControlService(
        store,
        runtime_config,
        redis_rate_limiter=try_create_rate_limiter(settings.redis_url),
    )
    analytics = AnalyticsEventTracker(store)
    rollouts = FeatureRolloutService(store, analytics)
    rollouts.seed_system_flags()
    return AppState(
        settings=settings,
        store=store,
        runtime_config=runtime_config,
        settings_service=settings_service,
        message_service=message_service,
        access_control=access_control,
        analytics=analytics,
        rollouts=rollouts,
        llm_provider=llm_provider,
        stt_provider=stt_provider,
        tts_provider=tts_provider,
        translator=translator,
    )


def main() -> None:
    settings = Settings.from_env()
    if settings.stt_provider == "local" and not settings.stt_local_enabled:
        raise ValueError(
            "STT_PROVIDER=local requires STT_LOCAL_ENABLED=true. "
            "Use STT_PROVIDER=openai or enable local STT and rebuild with STT_LOCAL_ENABLED=1."
        )
    if settings.stt_provider == "remote" and not settings.stt_remote_url:
        raise ValueError("STT_PROVIDER=remote requires STT_REMOTE_URL")
    upgrade_head(settings.database_url)
    state = build_state(settings)
    app = create_app(state)
    logger.info("Chatty REST API listening on port %s", settings.port)
    uvicorn.run(app, host="0.0.0.0", port=settings.port, log_level="info")


if __name__ == "__main__":
    main()
