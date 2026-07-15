from __future__ import annotations

from dataclasses import dataclass

from fastapi import Request

from chatty_rest.config import Settings
from chatty_rest.core.access_control import AccessControlService
from chatty_rest.core.analytics import AnalyticsEventTracker
from chatty_rest.core.message_service import MessageService
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.rollouts import FeatureRolloutService
from chatty_rest.core.settings_service import SettingsService
from chatty_rest.core.store import Store
from chatty_rest.i18n.translator import Translator
from chatty_rest.llm.base import LLMProvider
from chatty_rest.stt.base import STTProvider
from chatty_rest.tts.base import TTSProvider
from chatty_rest.audio_storage import TemporaryAudioStore


@dataclass
class AppState:
    settings: Settings
    store: Store
    runtime_config: RuntimeConfig
    settings_service: SettingsService
    message_service: MessageService
    access_control: AccessControlService
    analytics: AnalyticsEventTracker
    rollouts: FeatureRolloutService
    llm_provider: LLMProvider
    stt_provider: STTProvider
    tts_provider: TTSProvider
    translator: Translator
    audio_store: TemporaryAudioStore | None = None


def get_state(request: Request) -> AppState:
    return request.app.state.chatty  # type: ignore[attr-defined]
