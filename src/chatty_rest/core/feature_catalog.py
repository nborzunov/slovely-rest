from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class SystemFeatureFlag:
    key: str
    name: str
    description: str
    owner: str = "product"
    default_variant_key: str | None = None
    assignment_salt: str = "system"
    enabled_by_default: bool = True
    rollout_percentage: float = 100.0


SYSTEM_FEATURE_FLAGS: tuple[SystemFeatureFlag, ...] = (
    SystemFeatureFlag(
        key="help-copy-v2",
        name="Help copy v2",
        description="Alternative guided help copy shown after /help.",
        default_variant_key="guided",
        enabled_by_default=False,
        rollout_percentage=0.0,
    ),
    SystemFeatureFlag(
        key="command-level-settings",
        name="Level settings command",
        description="Controls /level and level-change callbacks outside onboarding.",
    ),
    SystemFeatureFlag(
        key="command-topic-settings",
        name="Topic settings command",
        description="Controls /topics, custom topics, and post-reset topic changes.",
    ),
    SystemFeatureFlag(
        key="command-correction-settings",
        name="Correction settings command",
        description="Controls /corrections and correction-mode callbacks.",
    ),
    SystemFeatureFlag(
        key="command-pronoun-settings",
        name="Pronoun settings command",
        description="Controls /pronouns and pronoun-change callbacks outside onboarding.",
    ),
    SystemFeatureFlag(
        key="command-reply-mode-settings",
        name="Reply mode settings command",
        description="Controls /reply_mode and reply-mode callbacks.",
    ),
    SystemFeatureFlag(
        key="command-voice-speed-settings",
        name="Voice speed settings command",
        description="Controls /voice_speed and voice-speed callbacks.",
    ),
    SystemFeatureFlag(
        key="command-language-settings",
        name="Language settings command",
        description="Controls /language and language-explanation callbacks.",
    ),
    SystemFeatureFlag(
        key="command-reset-conversation",
        name="Reset conversation command",
        description="Controls /reset and related topic-change flow.",
    ),
    SystemFeatureFlag(
        key="language-ru",
        name="Russian UI language",
        description="Controls whether Russian appears as a selectable UI language.",
    ),
    SystemFeatureFlag(
        key="stt-correction-reports",
        name="Speech transcription reports",
        description="Controls the report-transcription button and reporting callback.",
    ),
)
