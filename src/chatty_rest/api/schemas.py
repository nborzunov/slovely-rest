from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from pydantic import BaseModel, Field

from chatty_rest.models import (
    AccessCheckResult,
    CorrectionResult,
    IntegrationErrorDetail,
    MessageResponse,
    PipelineTimings,
    UserRecord,
    UserSettings,
)


class UpsertUserRequest(BaseModel):
    username: str | None = None
    first_name: str | None = None


class AccessResponse(AccessCheckResult):
    maintenance_message: str = ""
    rate_limit_short_count: int = 50
    rate_limit_short_hours: float = 12.0
    rate_limit_long_count: int = 250
    rate_limit_long_days: float = 7.0


class SettingsPatch(BaseModel):
    level: str | None = None
    topic: str | None = None
    session_topic_text: str | None = None
    pending_action: str | None = None
    corrections: str | None = None
    corrections_explicit: bool | None = None
    reply_mode: str | None = None
    voice_speed: str | None = None
    ui_lang: str | None = None
    explanation_lang: str | None = None
    explanations_in_your_language: bool | None = None
    pronouns: str | None = None
    awaiting_topic_change_opener: bool | None = None
    custom_topic: str | None = None
    begin_custom_topic: bool | None = None
    reset_conversation: bool | None = None
    clear_awaiting_topic_change_opener: bool | None = None


class ProcessMessageRequest(BaseModel):
    text: str
    correction_mode: str
    input_source: Literal["text", "voice"] = "text"
    stt_ms: int | None = None
    record_usage: bool = True


class MessageApiResponse(BaseModel):
    correction: CorrectionResult | None = None
    reply: str = ""
    reply_audio_base64: str | None = None
    tts_failed: bool = False
    timings: PipelineTimings = Field(default_factory=PipelineTimings)
    integration_errors: list[IntegrationErrorDetail] = Field(default_factory=list)

    @classmethod
    def from_message_response(cls, response: MessageResponse) -> MessageApiResponse:
        import base64

        audio_b64 = None
        if response.reply_audio:
            audio_b64 = base64.b64encode(response.reply_audio).decode("ascii")
        return cls(
            correction=response.correction,
            reply=response.reply,
            reply_audio_base64=audio_b64,
            tts_failed=response.tts_failed,
            timings=response.timings,
            integration_errors=response.integration_errors,
        )


class TranscribeResponse(BaseModel):
    text: str
    latency_ms: int
    chat_id: int | None = None
    message_id: int | None = None


class VoiceTranscriptionPut(BaseModel):
    text: str
    ttl_seconds: int = 86400


class SttReportCreate(BaseModel):
    user_id: int
    chat_id: int
    message_id: int
    transcript_text: str
    voice_file_id: str


class ConfigPut(BaseModel):
    values: dict[str, str]


class DashboardResponse(BaseModel):
    dau: int
    wau: int
    mau: int
    total_users: int
    new_users_7d: int
    messages_today: int
    settings_distributions: dict[str, list[dict[str, Any]]]
    usage_mix: dict[str, int]
    retention: list[dict[str, Any]]
    bot_private: bool


class UserListResponse(BaseModel):
    users: list[UserRecord]
    total: int


class UserDetailResponse(BaseModel):
    user: UserRecord
    settings: UserSettings
    total_messages: int


class SttReportsResponse(BaseModel):
    reports: list[dict[str, Any]]
    total: int


class IntegrationErrorsResponse(BaseModel):
    errors: list[dict[str, Any]]
    total: int
    step_totals: list[dict[str, Any]]
    grouped_stats: list[dict[str, Any]]


class BotMetaResponse(BaseModel):
    admin_telegram_ids: list[int]


class BanRequest(BaseModel):
    ban_type: str
    ban_hours: int = 24


class RuntimeConfigResponse(BaseModel):
    bot_private: bool
    maintenance_message: str
    rate_limit_short_count: int
    rate_limit_short_hours: float
    rate_limit_long_count: int
    rate_limit_long_days: float
    llm_provider: str
    openai_correction_model: str
    openai_conversation_model: str
    gemini_correction_model: str
    gemini_conversation_model: str
    correction_temperature: float
    conversation_temperature: float
    history_limit: int
    stt_provider: str
    stt_model: str
    stt_local_model: str
    stt_prompt: str
    tts_provider: str
    tts_model: str
    tts_voice: str
    admin_telegram_ids: str
