from __future__ import annotations

from chatty_rest.constants import (
    CUSTOM_TOPIC_MAX_LENGTH,
    DEFAULT_TOPIC,
    PENDING_AWAITING_CUSTOM_TOPIC,
    default_correction_mode_for_level,
)
from chatty_rest.core.store import Store
from chatty_rest.i18n.translator import Translator
from chatty_rest.models import (
    UserSettings,
    effective_explanation_lang,
    effective_topic_description,
    validate_correction_mode,
    validate_level,
    validate_reply_mode,
    validate_topic,
    validate_voice_speed,
    validate_pronouns,
)


class SettingsService:
    def __init__(self, store: Store, translator: Translator) -> None:
        self._store = store
        self._translator = translator

    @property
    def store(self) -> Store:
        return self._store

    def get_settings(self, user_id: int) -> UserSettings:
        return self._store.get_or_create_settings(user_id)

    def effective_correction_mode(self, settings: UserSettings) -> str:
        if settings.corrections:
            return settings.corrections
        return default_correction_mode_for_level(settings.level)

    def effective_explanation_lang(self, settings: UserSettings) -> str:
        return effective_explanation_lang(settings)

    def effective_topic_description(self, settings: UserSettings) -> str:
        return effective_topic_description(settings)

    def set_level(self, user_id: int, level: str) -> UserSettings:
        validated = validate_level(level)
        settings = self.get_settings(user_id)
        settings.level = validated
        if not settings.corrections_explicit:
            settings.corrections = default_correction_mode_for_level(validated)
        self._store.save_settings(settings)
        return settings

    def set_topic(self, user_id: int, topic: str) -> UserSettings:
        validated = validate_topic(topic)
        settings = self.get_settings(user_id)
        settings.topic = validated
        settings.session_topic_text = None
        settings.pending_action = None
        self._store.save_settings(settings)
        return settings

    def set_custom_topic(self, user_id: int, text: str) -> UserSettings:
        cleaned = " ".join(text.split())[:CUSTOM_TOPIC_MAX_LENGTH].strip()
        if not cleaned:
            raise ValueError("empty_custom_topic")
        settings = self.get_settings(user_id)
        settings.session_topic_text = cleaned
        settings.pending_action = None
        self._store.save_settings(settings)
        return settings

    def set_pending_action(self, user_id: int, action: str | None) -> UserSettings:
        settings = self.get_settings(user_id)
        settings.pending_action = action
        self._store.save_settings(settings)
        return settings

    def begin_custom_topic(self, user_id: int) -> UserSettings:
        return self.set_pending_action(user_id, PENDING_AWAITING_CUSTOM_TOPIC)

    def set_corrections(self, user_id: int, mode: str) -> UserSettings:
        validated = validate_correction_mode(mode)
        settings = self.get_settings(user_id)
        settings.corrections = validated
        settings.corrections_explicit = True
        self._store.save_settings(settings)
        return settings

    def set_reply_mode(self, user_id: int, mode: str) -> UserSettings:
        validated = validate_reply_mode(mode)
        settings = self.get_settings(user_id)
        settings.reply_mode = validated
        self._store.save_settings(settings)
        return settings

    def set_voice_speed(self, user_id: int, speed: str) -> UserSettings:
        validated = validate_voice_speed(speed)
        settings = self.get_settings(user_id)
        settings.voice_speed = validated
        self._store.save_settings(settings)
        return settings

    def set_pronouns(self, user_id: int, value: str) -> UserSettings:
        validated = validate_pronouns(value)
        settings = self.get_settings(user_id)
        settings.pronouns = validated
        self._store.save_settings(settings)
        return settings

    def set_ui_language(self, user_id: int, lang: str) -> UserSettings:
        if not self._translator.has_locale(lang):
            raise ValueError("unsupported_ui_language")
        settings = self.get_settings(user_id)
        settings.ui_lang = lang
        self._store.save_settings(settings)
        return settings

    def set_explanation_language(self, user_id: int, lang: str) -> UserSettings:
        if lang not in self._translator.supported_explanation_languages():
            raise ValueError("unsupported_explanation_language")
        settings = self.get_settings(user_id)
        settings.explanation_lang = lang
        self._store.save_settings(settings)
        return settings

    def set_explanations_in_your_language(
        self, user_id: int, enabled: bool
    ) -> UserSettings:
        settings = self.get_settings(user_id)
        settings.explanations_in_your_language = enabled
        self._store.save_settings(settings)
        return settings

    def reset_conversation(self, user_id: int) -> UserSettings:
        self._store.clear_history(user_id)
        settings = self.get_settings(user_id)
        settings.topic = DEFAULT_TOPIC
        settings.session_topic_text = None
        settings.pending_action = None
        settings.awaiting_topic_change_opener = True
        self._store.save_settings(settings)
        return settings

    def clear_awaiting_topic_change_opener(self, user_id: int) -> UserSettings:
        settings = self.get_settings(user_id)
        settings.awaiting_topic_change_opener = False
        self._store.save_settings(settings)
        return settings

    def available_ui_languages(self) -> list[str]:
        return self._translator.available_locales()

    def available_explanation_languages(self) -> list[str]:
        return self._translator.supported_explanation_languages()
