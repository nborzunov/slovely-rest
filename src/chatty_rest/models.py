from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

from chatty_rest.constants import (
    CORRECTION_MODES,
    PRONOUNS,
    REPLY_MODES,
    VOICE_SPEEDS,
    CorrectionMode,
    Level,
    Pronouns,
    ReplyMode,
    TOPICS,
    Topic,
    VoiceSpeed,
)


class Mistake(BaseModel):
    span: str
    fix: str
    type: str
    explanation: str
    severity: Literal["critical", "minor"]


class CorrectionResult(BaseModel):
    original: str
    corrected: str
    mistakes: list[Mistake] = Field(default_factory=list)


class UserSettings(BaseModel):
    user_id: int
    level: Level = "intermediate"
    topic: Topic = "everyday"
    corrections: CorrectionMode | None = None
    corrections_explicit: bool = False
    reply_mode: ReplyMode = "voice"
    voice_speed: VoiceSpeed = "normal"
    ui_lang: str = "en"
    explanation_lang: str = "en"
    explanations_in_your_language: bool = True
    pronouns: Pronouns | None = None
    session_topic_text: str | None = None
    pending_action: str | None = None
    awaiting_topic_change_opener: bool = False


def effective_explanation_lang(settings: UserSettings) -> str:
    if settings.explanations_in_your_language:
        return settings.ui_lang
    return "sl"


def effective_topic_description(settings: UserSettings) -> str:
    from chatty_rest.constants import TOPIC_DESCRIPTIONS

    if settings.session_topic_text:
        return settings.session_topic_text
    return TOPIC_DESCRIPTIONS[settings.topic]


class HistoryMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str
    created_at: datetime


class PipelineTimings(BaseModel):
    stt_ms: int | None = None
    correction_ms: int | None = None
    conversation_ms: int | None = None
    tts_ms: int | None = None

    @property
    def llm_wall_ms(self) -> int:
        correction_ms = self.correction_ms or 0
        conversation_ms = self.conversation_ms or 0
        tts_ms = self.tts_ms or 0
        if correction_ms == 0 and conversation_ms == 0:
            return 0
        reply_pipeline_ms = conversation_ms + tts_ms if conversation_ms else 0
        return max(correction_ms, reply_pipeline_ms)

    @property
    def total_ms(self) -> int:
        parts = [self.stt_ms, self.llm_wall_ms or None]
        return sum(ms for ms in parts if ms is not None)


class IntegrationErrorDetail(BaseModel):
    step: str
    error: str
    traceback: str = ""


class MessageResponse(BaseModel):
    correction: CorrectionResult | None = None
    reply: str = ""
    reply_audio: bytes | None = None
    tts_failed: bool = False
    voice_degraded: bool = False
    timings: PipelineTimings = Field(default_factory=PipelineTimings)
    integration_errors: list[IntegrationErrorDetail] = Field(default_factory=list)


BanStatus = Literal["none", "temporary", "permanent"]
UsageEventType = Literal["message", "voice_message"]


class UserRecord(BaseModel):
    id: int
    username: str | None = None
    first_name: str | None = None
    first_seen_at: datetime
    last_seen_at: datetime
    last_message_at: datetime | None = None
    ban_status: BanStatus = "none"
    ban_until: datetime | None = None
    is_admin: bool = False


class AccessCheckResult(BaseModel):
    allowed: bool
    reason: Literal["ok", "banned", "private", "rate_limited"] = "ok"
    reset_at: datetime | None = None
    limit_window: Literal["short", "long"] | None = None


def validate_level(value: str) -> Level:
    if value not in ("beginner", "intermediate", "advanced", "native"):
        raise ValueError(f"Invalid level: {value}")
    return value  # type: ignore[return-value]


def validate_correction_mode(value: str) -> CorrectionMode:
    if value not in CORRECTION_MODES:
        raise ValueError(f"Invalid correction mode: {value}")
    return value  # type: ignore[return-value]


def validate_topic(value: str) -> Topic:
    if value not in TOPICS:
        raise ValueError(f"Invalid topic: {value}")
    return value  # type: ignore[return-value]


def validate_reply_mode(value: str) -> ReplyMode:
    if value not in REPLY_MODES:
        raise ValueError(f"Invalid reply mode: {value}")
    return value  # type: ignore[return-value]


def validate_voice_speed(value: str) -> VoiceSpeed:
    if value not in VOICE_SPEEDS:
        raise ValueError(f"Invalid voice speed: {value}")
    return value  # type: ignore[return-value]


def validate_pronouns(value: str) -> Pronouns:
    if value not in PRONOUNS:
        raise ValueError(f"Invalid pronouns: {value}")
    return value  # type: ignore[return-value]


class PhraseOfTheDayRecord(BaseModel):
    id: int
    phrase_text: str
    date_sent: date
    useful_count: int = 0
    not_useful_count: int = 0
    telegram_broadcasted: bool = False
