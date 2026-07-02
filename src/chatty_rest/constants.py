from __future__ import annotations

from typing import Literal

Level = Literal["beginner", "intermediate", "advanced", "native"]
CorrectionMode = Literal["comprehensive", "critical"]
ReplyMode = Literal["voice", "text"]
VoiceSpeed = Literal["slow", "normal", "fast"]
Pronouns = Literal["he", "she", "they"]
InputSource = Literal["text", "voice"]
Topic = Literal[
    "everyday",
    "shopping",
    "housing",
    "work",
    "official",
    "health",
    "food",
    "social",
    "studies",
    "hobbies",
]

LEVELS: tuple[Level, ...] = ("beginner", "intermediate", "advanced", "native")
CORRECTION_MODES: tuple[CorrectionMode, ...] = ("comprehensive", "critical")
REPLY_MODES: tuple[ReplyMode, ...] = ("voice", "text")
VOICE_SPEEDS: tuple[VoiceSpeed, ...] = ("slow", "normal", "fast")
PRONOUNS: tuple[Pronouns, ...] = ("he", "she", "they")
TTS_SPEED_BASE = 0.9
VOICE_SPEED_MULTIPLIERS: dict[VoiceSpeed, float] = {
    "slow": 0.9,
    "normal": 1.0,
    "fast": 1.1,
}
TOPICS: tuple[Topic, ...] = (
    "everyday",
    "shopping",
    "housing",
    "work",
    "official",
    "health",
    "food",
    "social",
    "studies",
    "hobbies",
)

DEFAULT_LEVEL: Level = "intermediate"
DEFAULT_TOPIC: Topic = "everyday"
DEFAULT_REPLY_MODE: ReplyMode = "voice"
DEFAULT_VOICE_SPEED: VoiceSpeed = "normal"
DEFAULT_UI_LANG = "en"
DEFAULT_EXPLANATION_LANG = "en"
DEFAULT_EXPLANATIONS_IN_YOUR_LANGUAGE = True

ONBOARDING_INTRO_LANG = "en"
UI_LANGUAGES: tuple[str, ...] = ("en", "ru")
PENDING_AWAITING_CUSTOM_TOPIC = "awaiting_custom_topic"
CUSTOM_TOPIC_MAX_LENGTH = 200

TOPIC_DESCRIPTIONS: dict[Topic, str] = {
    "everyday": "everyday life, weather, daily plans",
    "shopping": "shopping, errands, post office, bank",
    "housing": "rent, apartment, landlord, neighbors, utilities",
    "work": "workplace small talk, colleagues, office culture",
    "official": "government offices, documents, appointments (URSP, eUprava)",
    "health": "doctor, pharmacy, symptoms, healthcare",
    "food": "restaurants, cooking, ordering food",
    "social": "friends, invitations, weekend plans",
    "studies": "university, classes, exams, campus life",
    "hobbies": "sports, music, interests, free time",
}


def default_correction_mode_for_level(level: Level) -> CorrectionMode:
    if level in ("beginner", "intermediate"):
        return "comprehensive"
    return "critical"


def voice_speed_value(speed: VoiceSpeed) -> float:
    return TTS_SPEED_BASE * VOICE_SPEED_MULTIPLIERS[speed]


MAX_VOICE_DURATION_SECONDS = 60
