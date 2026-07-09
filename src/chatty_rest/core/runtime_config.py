from __future__ import annotations

import time
from typing import Any

from chatty_rest.config import Settings
from chatty_rest.core.store import Store

_DEFAULT_MAINTENANCE = "The bot is down for maintenance at the moment. Please try again later."


def parse_admin_telegram_ids(raw: str) -> frozenset[int]:
    if not raw.strip():
        return frozenset()
    return frozenset(int(part.strip()) for part in raw.split(",") if part.strip())


class RuntimeConfig:
    def __init__(self, store: Store, settings: Settings, cache_ttl_seconds: float = 30.0) -> None:
        self._store = store
        self._settings = settings
        self._cache_ttl = cache_ttl_seconds
        self._cache: dict[str, Any] = {}
        self._loaded_at: float = 0.0

    def _refresh_if_stale(self) -> None:
        now = time.monotonic()
        if now - self._loaded_at < self._cache_ttl and self._cache:
            return
        self._cache = self._store.get_all_config()
        self._loaded_at = now

    def invalidate(self) -> None:
        self._loaded_at = 0.0
        self._cache = {}

    def _get_str(self, key: str, env_default: str) -> str:
        self._refresh_if_stale()
        value = self._cache.get(key)
        if value is None or value == "":
            return env_default
        return str(value)

    def _get_bool(self, key: str, default: bool = False) -> bool:
        self._refresh_if_stale()
        value = self._cache.get(key)
        if value is None:
            return default
        return str(value).lower() in ("1", "true", "yes", "on")

    def _get_int(self, key: str, default: int) -> int:
        self._refresh_if_stale()
        value = self._cache.get(key)
        if value is None or value == "":
            return default
        return int(value)

    def _get_float(self, key: str, default: float) -> float:
        self._refresh_if_stale()
        value = self._cache.get(key)
        if value is None or value == "":
            return default
        return float(value)

    @property
    def bot_private(self) -> bool:
        return self._get_bool("bot_private", False)

    @property
    def maintenance_message(self) -> str:
        return self._get_str("maintenance_message", _DEFAULT_MAINTENANCE)

    @property
    def rate_limit_short_count(self) -> int:
        return self._get_int("rate_limit_short_count", 50)

    @property
    def rate_limit_short_hours(self) -> float:
        return self._get_float("rate_limit_short_hours", 12.0)

    @property
    def rate_limit_long_count(self) -> int:
        return self._get_int("rate_limit_long_count", 250)

    @property
    def rate_limit_long_days(self) -> float:
        return self._get_float("rate_limit_long_days", 7.0)

    @property
    def llm_provider(self) -> str:
        return self._get_str("llm_provider", self._settings.llm_provider).lower()

    @property
    def openai_correction_model(self) -> str:
        self._refresh_if_stale()
        for key in ("openai_correction_model", "openai_model"):
            value = self._cache.get(key)
            if value is not None and str(value).strip():
                return str(value)
        return self._settings.openai_correction_model

    @property
    def openai_conversation_model(self) -> str:
        return self._get_str(
            "openai_conversation_model", self._settings.openai_conversation_model
        )

    @property
    def openai_model(self) -> str:
        return self.openai_correction_model

    @property
    def gemini_correction_model(self) -> str:
        self._refresh_if_stale()
        for key in ("gemini_correction_model", "gemini_model"):
            value = self._cache.get(key)
            if value is not None and str(value).strip():
                return str(value)
        return self._settings.gemini_correction_model

    @property
    def gemini_conversation_model(self) -> str:
        return self._get_str(
            "gemini_conversation_model", self._settings.gemini_conversation_model
        )

    @property
    def gemini_model(self) -> str:
        return self.gemini_correction_model

    @property
    def correction_temperature(self) -> float:
        return self._get_float("correction_temperature", self._settings.correction_temperature)

    @property
    def conversation_temperature(self) -> float:
        return self._get_float(
            "conversation_temperature", self._settings.conversation_temperature
        )

    @property
    def history_limit(self) -> int:
        return self._get_int("history_limit", self._settings.history_limit)

    @property
    def stt_provider(self) -> str:
        return self._get_str("stt_provider", self._settings.stt_provider).lower()

    @property
    def stt_model(self) -> str:
        return self._get_str("stt_model", self._settings.stt_model)

    @property
    def stt_local_model(self) -> str:
        return self._get_str("stt_local_model", self._settings.stt_local_model)

    @property
    def stt_prompt(self) -> str:
        return self._get_str("stt_prompt", self._settings.stt_prompt)

    @property
    def tts_provider(self) -> str:
        return self._get_str("tts_provider", self._settings.tts_provider).lower()

    @property
    def tts_model(self) -> str:
        return self._get_str("tts_model", self._settings.tts_model)

    @property
    def tts_voice(self) -> str:
        return self._get_str("tts_voice", self._settings.tts_voice)

    @property
    def llm_timeout_seconds(self) -> float:
        return self._get_float("llm_timeout_seconds", self._settings.llm_timeout_seconds)

    @property
    def stt_timeout_seconds(self) -> float:
        return self._get_float("stt_timeout_seconds", self._settings.stt_timeout_seconds)

    @property
    def tts_timeout_seconds(self) -> float:
        return self._get_float("tts_timeout_seconds", self._settings.tts_timeout_seconds)

    @property
    def practice_turn_max_budget_ms(self) -> int:
        return self._get_int(
            "practice_turn_max_budget_ms",
            self._settings.practice_turn_max_budget_ms,
        )

    @property
    def practice_turn_min_fallback_budget_ms(self) -> int:
        return self._get_int(
            "practice_turn_min_fallback_budget_ms",
            self._settings.practice_turn_min_fallback_budget_ms,
        )

    @property
    def practice_turn_min_tts_budget_ms(self) -> int:
        return self._get_int(
            "practice_turn_min_tts_budget_ms",
            self._settings.practice_turn_min_tts_budget_ms,
        )

    @property
    def max_message_chars(self) -> int:
        return self._get_int("max_message_chars", self._settings.max_message_chars)

    @property
    def max_voice_bytes(self) -> int:
        return self._get_int("max_voice_bytes", self._settings.max_voice_bytes)

    @property
    def max_transcript_chars(self) -> int:
        return self._get_int("max_transcript_chars", self._settings.max_transcript_chars)

    @property
    def max_reply_audio_bytes(self) -> int:
        return self._get_int("max_reply_audio_bytes", self._settings.max_reply_audio_bytes)

    @property
    def admin_telegram_ids(self) -> frozenset[int]:
        raw = self._get_str(
            "admin_telegram_ids",
            ",".join(str(uid) for uid in sorted(self._settings.admin_telegram_ids)),
        )
        return parse_admin_telegram_ids(raw)

    @property
    def admin_telegram_ids_display(self) -> str:
        ids = self.admin_telegram_ids
        if not ids:
            return ""
        return ",".join(str(uid) for uid in sorted(ids))
