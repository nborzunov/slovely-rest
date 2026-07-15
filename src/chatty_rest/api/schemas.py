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
    source_platform: Literal["telegram", "web"] = "telegram"
    stt_ms: int | None = None
    record_usage: bool = True
    request_id: str | None = None
    idempotency_key: str | None = None
    caller_timeout_ms: int | None = None


class MessageApiResponse(BaseModel):
    correction: CorrectionResult | None = None
    reply: str = ""
    reply_audio_base64: str | None = None
    tts_failed: bool = False
    timings: PipelineTimings = Field(default_factory=PipelineTimings)
    integration_errors: list[IntegrationErrorDetail] = Field(default_factory=list)
    request_id: str | None = None
    practice_turn_id: int | None = None
    practice_turn_status: str | None = None
    idempotent_replay: bool = False
    replay_status: Literal["none", "retained", "expired"] = "none"
    voice_degraded: bool = False

    @classmethod
    def from_message_response(
        cls,
        response: MessageResponse,
        *,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        practice_turn_status: str | None = None,
        idempotent_replay: bool = False,
        replay_status: Literal["none", "retained", "expired"] | None = None,
    ) -> MessageApiResponse:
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
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            practice_turn_status=practice_turn_status,
            idempotent_replay=idempotent_replay,
            replay_status=replay_status
            or ("retained" if idempotent_replay else "none"),
            voice_degraded=response.tts_failed or response.voice_degraded,
        )


class HealthResponse(BaseModel):
    status: str
    database: str | None = None


class ReadinessDependencyStatus(BaseModel):
    name: str
    status: Literal["ready", "degraded", "missing", "skipped"]
    required: bool = True
    detail: str = ""


class ReadinessResponse(BaseModel):
    status: Literal["ready", "degraded"]
    ready: bool
    checked_at: datetime
    mode: Literal["compatibility", "production"] = "compatibility"
    legacy_token_accepted: bool = True
    missing_scoped_tokens: list[str] = Field(default_factory=list)
    dependencies: list[ReadinessDependencyStatus]


class AdminOperationalHealthResponse(BaseModel):
    readiness: ReadinessResponse
    architecture_health: dict[str, Any] = Field(default_factory=dict)
    retention: dict[str, Any] = Field(default_factory=dict)
    rollups: dict[str, Any] = Field(default_factory=dict)
    data_sources: dict[str, Any] = Field(default_factory=dict)


class RequestTraceResponse(BaseModel):
    request_id: str
    practice_turn: dict[str, Any] | None = None
    usage_outcomes: list[dict[str, Any]] = Field(default_factory=list)
    provider_events: list[dict[str, Any]] = Field(default_factory=list)
    integration_errors: list[dict[str, Any]] = Field(default_factory=list)
    analytics_events: list[dict[str, Any]] = Field(default_factory=list)
    audit_entries: list[dict[str, Any]] = Field(default_factory=list)
    sensitive_payloads_hidden: bool = True


class TranscribeResponse(BaseModel):
    text: str
    latency_ms: int
    chat_id: int | None = None
    message_id: int | None = None
    request_id: str | None = None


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


class ConfigMetadataResponse(BaseModel):
    items: list[dict[str, Any]]


class AuditLogResponse(BaseModel):
    entries: list[dict[str, Any]]
    total: int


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
    product_metrics: dict[str, Any] = Field(default_factory=dict)
    bot_private: bool


class CostsResponse(BaseModel):
    days: int
    period_start: datetime
    period_end: datetime
    active_users: int
    billable_users: int
    billable_turns: int = 0
    successful_practice_turns: int = 0
    currency_totals: dict[str, float]
    averages: dict[str, dict[str, float]]
    providers: list[dict[str, Any]]


class UserListResponse(BaseModel):
    users: list[UserRecord]
    total: int


class UserDetailResponse(BaseModel):
    user: UserRecord
    settings: UserSettings
    total_messages: int
    recent_turns: list[dict[str, Any]] = Field(default_factory=list)


class SttReportsResponse(BaseModel):
    reports: list[dict[str, Any]]
    total: int


class IntegrationErrorsResponse(BaseModel):
    errors: list[dict[str, Any]]
    total: int
    step_totals: list[dict[str, Any]]
    grouped_stats: list[dict[str, Any]]
    fallback_warnings: list[dict[str, Any]] = Field(default_factory=list)
    architecture_health: dict[str, Any] = Field(default_factory=dict)


class AnalyticsEventCreate(BaseModel):
    event_name: str
    source_service: str
    occurred_at: datetime | None = None
    user_id: int | None = None
    request_id: str | None = None
    practice_turn_id: int | None = None
    feature_key: str | None = None
    experiment_key: str | None = None
    variant_key: str | None = None
    assignment_id: int | None = None
    integration_error_id: int | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class AnalyticsEventCreateResponse(BaseModel):
    id: int
    status: str = "ok"


class AnalyticsEventsResponse(BaseModel):
    events: list[dict[str, Any]]
    total: int


class FeatureEvaluationResponse(BaseModel):
    feature_key: str
    enabled: bool
    variant_key: str | None = None
    experiment_key: str | None = None
    assignment_id: int | None = None
    experiment_assignment_id: int | None = None
    reason: str
    bucket: int | None = None
    tracking_context: dict[str, Any] = Field(default_factory=dict)


class FeatureExposureCreate(BaseModel):
    user_id: int
    request_id: str | None = None
    surface: str = "bot"
    metadata: dict[str, Any] = Field(default_factory=dict)


class FeatureExposureResponse(BaseModel):
    exposure_id: int
    decision: FeatureEvaluationResponse


class FeatureFlagPut(BaseModel):
    name: str
    description: str = ""
    enabled: bool = False
    rollout_percentage: float = 0.0
    targeting_rules: dict[str, Any] = Field(default_factory=dict)
    default_variant_key: str | None = None
    owner: str = "product"
    assignment_salt: str = "default"


class FeatureFlagsResponse(BaseModel):
    flags: list[dict[str, Any]]


class FeatureOverridesResponse(BaseModel):
    overrides: list[dict[str, Any]]


class FeatureOverridePut(BaseModel):
    user_id: int
    enabled: bool
    variant_key: str | None = None
    reason: str = ""


class ExperimentPut(BaseModel):
    feature_key: str
    name: str
    primary_metric_key: str
    description: str = ""
    status: str = "draft"
    eligibility_rules: dict[str, Any] = Field(default_factory=dict)
    primary_event_name: str | None = None
    guardrail_metrics: list[Any] = Field(default_factory=list)
    owner: str = "product"
    assignment_salt: str = "default"


class ExperimentVariantPut(BaseModel):
    name: str
    weight: float
    config: dict[str, Any] = Field(default_factory=dict)


class ExperimentsResponse(BaseModel):
    experiments: list[dict[str, Any]]


class ExperimentVariantsResponse(BaseModel):
    variants: list[dict[str, Any]]


class ExperimentReportResponse(BaseModel):
    variants: list[dict[str, Any]]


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
    stt_prompt: str
    tts_provider: str
    tts_model: str
    tts_voice: str
    llm_timeout_seconds: float
    stt_timeout_seconds: float
    tts_timeout_seconds: float
    practice_turn_max_budget_ms: int
    practice_turn_min_fallback_budget_ms: int
    practice_turn_min_tts_budget_ms: int
    max_message_chars: int
    max_voice_bytes: int
    max_transcript_chars: int
    max_reply_audio_bytes: int
    admin_telegram_ids: str


class TelegramServiceAuthRequest(BaseModel):
    telegram_id: int
    username: str | None = None
    first_name: str | None = None


class TelegramServiceAuthResponse(BaseModel):
    user_id: int


class TelegramAuthRequest(BaseModel):
    id: int
    first_name: str | None = None
    last_name: str | None = None
    username: str | None = None
    photo_url: str | None = None
    auth_date: int
    hash: str


class GoogleAuthRequest(BaseModel):
    id_token: str


class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshRequest(BaseModel):
    refresh_token: str | None = None


class LinkRequest(BaseModel):
    provider: Literal["telegram", "google"]
    telegram: TelegramAuthRequest | None = None
    id_token: str | None = None


class UserMeResponse(BaseModel):
    user_id: int
    created_at: datetime
    last_seen_at: datetime
    is_admin: bool
    linked_providers: list[str]


class ChatTurnResponse(BaseModel):
    id: int
    user_content: str
    input_source: str
    source_platform: Literal["telegram", "web"]
    ai_reply_text: str
    correction: dict | None = None
    has_audio: bool
    created_at: datetime


class HistoryResponse(BaseModel):
    turns: list[ChatTurnResponse]
    next_cursor: int | None = None


from datetime import date, datetime
class PhraseOfTheDayResponse(BaseModel):
    id: int
    phrase_text: str
    date_sent: datetime
    translation: str | None = None
    examples: list[str] | None = None
    useful_count: int
    not_useful_count: int
    telegram_broadcasted: bool

class PhraseOfTheDayListResponse(BaseModel):
    phrases: list[PhraseOfTheDayResponse]

class PhraseFeedbackRequest(BaseModel):
    phrase_id: int
    action: Literal["useful", "not_useful"]
