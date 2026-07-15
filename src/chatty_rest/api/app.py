from __future__ import annotations

import json
import logging
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx
from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    FastAPI,
    File,
    HTTPException,
    Query,
    Request,
    Response,
    UploadFile,
)

from chatty_rest.api.auth import require_api_token, require_web_auth
from chatty_rest.api.deps import AppState, get_state
from chatty_rest.api.schemas import (
    AccessResponse,
    AnalyticsEventCreate,
    AnalyticsEventCreateResponse,
    AnalyticsEventsResponse,
    AuditLogResponse,
    BanRequest,
    BotMetaResponse,
    ConfigMetadataResponse,
    ConfigPut,
    CostsResponse,
    DashboardResponse,
    ExperimentReportResponse,
    ExperimentsResponse,
    ExperimentPut,
    ExperimentVariantPut,
    ExperimentVariantsResponse,
    FeatureFlagPut,
    FeatureFlagsResponse,
    FeatureEvaluationResponse,
    FeatureExposureCreate,
    FeatureExposureResponse,
    FeatureOverridePut,
    FeatureOverridesResponse,
    AdminOperationalHealthResponse,
    HealthResponse,
    IntegrationErrorsResponse,
    MessageApiResponse,
    PhraseOfTheDayListResponse,
    PhraseOfTheDayResponse,
    PhraseFeedbackRequest,
    ProcessMessageRequest,
    ReadinessDependencyStatus,
    ReadinessResponse,
    RequestTraceResponse,
    RuntimeConfigResponse,
    SettingsPatch,
    SttReportCreate,
    SttReportsResponse,
    TranscribeResponse,
    UpsertUserRequest,
    UserDetailResponse,
    UserListResponse,
    VoiceTranscriptionPut,
    TelegramServiceAuthRequest,
    TelegramServiceAuthResponse,
    TelegramAuthRequest,
    GoogleAuthRequest,
    TokenResponse,
    RefreshRequest,
    LinkRequest,
    UserMeResponse,
    ChatTurnResponse,
    HistoryResponse,
)
from chatty_rest.constants import PENDING_AWAITING_CUSTOM_TOPIC
from chatty_rest.core.config_metadata import SECRET_CONFIG_KEYS, validate_config_value
from chatty_rest.core.costs import build_cost_report
from chatty_rest.core.request_context import RequestContext
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.models import (
    CorrectionResult,
    PipelineTimings,
    UsageEventType,
    UserSettings,
)
from chatty_rest.stt.base import STTProviderError

logger = logging.getLogger(__name__)
_STT_FAILURE_MESSAGE = "We couldn't process your recording. Try to speak louder and more clearly."

_SETTINGS_DISTRIBUTION_KEYS = (
    "level",
    "topic",
    "reply_mode",
    "corrections",
    "voice_speed",
    "ui_lang",
    "pronouns",
)


def _access_response(state: AppState, user_id: int, *, billable: bool) -> AccessResponse:
    user = state.store.get_user(user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    rc = state.runtime_config
    result = (
        state.access_control.check_billable(user)
        if billable
        else state.access_control.check_general(user)
    )
    return AccessResponse(
        allowed=result.allowed,
        reason=result.reason,
        reset_at=result.reset_at,
        limit_window=result.limit_window,
        maintenance_message=rc.maintenance_message,
        rate_limit_short_count=rc.rate_limit_short_count,
        rate_limit_short_hours=rc.rate_limit_short_hours,
        rate_limit_long_count=rc.rate_limit_long_count,
        rate_limit_long_days=rc.rate_limit_long_days,
    )


def _runtime_snapshot(rc: RuntimeConfig) -> RuntimeConfigResponse:
    return RuntimeConfigResponse(
        bot_private=rc.bot_private,
        maintenance_message=rc.maintenance_message,
        rate_limit_short_count=rc.rate_limit_short_count,
        rate_limit_short_hours=rc.rate_limit_short_hours,
        rate_limit_long_count=rc.rate_limit_long_count,
        rate_limit_long_days=rc.rate_limit_long_days,
        llm_provider=rc.llm_provider,
        openai_correction_model=rc.openai_correction_model,
        openai_conversation_model=rc.openai_conversation_model,
        gemini_correction_model=rc.gemini_correction_model,
        gemini_conversation_model=rc.gemini_conversation_model,
        correction_temperature=rc.correction_temperature,
        conversation_temperature=rc.conversation_temperature,
        history_limit=rc.history_limit,
        stt_provider=rc.stt_provider,
        stt_model=rc.stt_model,
        stt_prompt=rc.stt_prompt,
        tts_provider=rc.tts_provider,
        tts_model=rc.tts_model,
        tts_voice=rc.tts_voice,
        llm_timeout_seconds=rc.llm_timeout_seconds,
        stt_timeout_seconds=rc.stt_timeout_seconds,
        tts_timeout_seconds=rc.tts_timeout_seconds,
        practice_turn_max_budget_ms=rc.practice_turn_max_budget_ms,
        practice_turn_min_fallback_budget_ms=rc.practice_turn_min_fallback_budget_ms,
        practice_turn_min_tts_budget_ms=rc.practice_turn_min_tts_budget_ms,
        max_message_chars=rc.max_message_chars,
        max_voice_bytes=rc.max_voice_bytes,
        max_transcript_chars=rc.max_transcript_chars,
        max_reply_audio_bytes=rc.max_reply_audio_bytes,
        admin_telegram_ids=",".join(str(i) for i in sorted(rc.admin_telegram_ids)),
    )


def _track_event(
    state: AppState,
    *,
    event_name: str,
    source_service: str,
    user_id: int | None = None,
    request_id: str | None = None,
    practice_turn_id: int | None = None,
    feature_key: str | None = None,
    experiment_key: str | None = None,
    variant_key: str | None = None,
    assignment_id: int | None = None,
    integration_error_id: int | None = None,
    metadata: dict[str, Any] | None = None,
) -> None:
    try:
        state.analytics.track(
            event_name=event_name,
            source_service=source_service,
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            feature_key=feature_key,
            experiment_key=experiment_key,
            variant_key=variant_key,
            assignment_id=assignment_id,
            integration_error_id=integration_error_id,
            metadata=metadata or {},
        )
    except Exception:  # noqa: BLE001
        logger.exception("Analytics event tracking failed for %s", event_name)


def _settings_patch_key(patch: SettingsPatch) -> str | None:
    for key, value in patch.model_dump().items():
        if value is not None:
            return key
    return None


def _apply_response_limits(response, rc: RuntimeConfig) -> None:
    if response.reply_audio and len(response.reply_audio) > rc.max_reply_audio_bytes:
        response.reply_audio = None
        response.tts_failed = True


def _latency_bucket(latency_ms: int | None) -> str:
    if latency_ms is None:
        return "unknown"
    if latency_ms < 2_000:
        return "lt_2s"
    if latency_ms < 5_000:
        return "2s_5s"
    if latency_ms < 10_000:
        return "5s_10s"
    return "gte_10s"


def _retained_until_for_replay(state: AppState) -> datetime:
    retention_days = 7
    try:
        for policy in state.store.list_retention_policies():
            if policy["category"] == "practice_replay_summaries":
                retention_days = int(policy["retention_days"])
                break
    except Exception:  # noqa: BLE001
        logger.exception("Could not read replay retention policy; using default")
    return datetime.now(timezone.utc) + timedelta(days=retention_days)


def _response_from_replay_summary(
    summary: dict,
    *,
    request_id: str,
    practice_turn_id: int,
    practice_turn_status: str,
) -> MessageApiResponse:
    correction = None
    correction_payload = summary.get("correction_payload") or {}
    if correction_payload.get("original") and correction_payload.get("corrected"):
        correction = CorrectionResult.model_validate(correction_payload)
    timings = PipelineTimings.model_validate(summary.get("timings") or {})
    degradation = summary.get("tts_degradation_state")
    return MessageApiResponse(
        correction=correction,
        reply=summary.get("reply_text") or summary.get("safe_fallback_text") or "",
        tts_failed=bool(degradation and degradation != "none"),
        timings=timings,
        request_id=request_id,
        practice_turn_id=practice_turn_id,
        practice_turn_status=practice_turn_status,
        idempotent_replay=True,
        replay_status="retained",
        voice_degraded=bool(degradation and degradation != "none"),
    )


def _feature_decision_response(decision) -> FeatureEvaluationResponse:
    return FeatureEvaluationResponse(
        feature_key=decision.feature_key,
        enabled=decision.enabled,
        variant_key=decision.variant_key,
        experiment_key=decision.experiment_key,
        assignment_id=decision.assignment_id,
        experiment_assignment_id=decision.experiment_assignment_id,
        reason=decision.reason,
        bucket=decision.bucket,
        tracking_context=decision.tracking_context,
    )


def _dependency_status(
    name: str,
    status: str,
    *,
    required: bool = True,
    detail: str = "",
) -> ReadinessDependencyStatus:
    return ReadinessDependencyStatus(
        name=name,
        status=status,  # type: ignore[arg-type]
        required=required,
        detail=detail,
    )


def _build_readiness_response(state: AppState) -> ReadinessResponse:
    dependencies: list[ReadinessDependencyStatus] = []

    try:
        with state.store._connect() as conn:  # noqa: SLF001
            conn.execute("SELECT 1")
        dependencies.append(_dependency_status("postgresql", "ready"))
    except Exception as exc:  # noqa: BLE001
        dependencies.append(_dependency_status("postgresql", "degraded", detail=str(exc)))

    try:
        with state.store._connect() as conn:  # noqa: SLF001
            row = conn.execute(
                "SELECT version_num FROM alembic_version ORDER BY version_num DESC LIMIT 1"
            ).fetchone()
        dependencies.append(
            _dependency_status(
                "migrations",
                "ready" if row else "missing",
                detail=str(row["version_num"]) if row else "missing alembic_version",
            )
        )
    except Exception as exc:  # noqa: BLE001
        dependencies.append(_dependency_status("migrations", "degraded", detail=str(exc)))

    settings = state.settings
    missing_tokens = [
        name
        for name, value in (
            ("telegram", settings.telegram_rest_api_token),
            ("admin", settings.admin_rest_api_token),
            ("worker", settings.worker_rest_api_token),
        )
        if not value
    ]
    dependencies.append(
        _dependency_status(
            "scoped_service_tokens",
            "missing" if missing_tokens else "ready",
            required=False,
            detail=", ".join(missing_tokens) if missing_tokens else "configured",
        )
    )
    dependencies.append(
        _dependency_status(
            "redis",
            "ready" if settings.redis_url else "skipped",
            required=False,
            detail="configured" if settings.redis_url else "not required for this topology",
        )
    )

    stt_provider = state.runtime_config.stt_provider
    if stt_provider == "remote":
        if not settings.stt_remote_url:
            dependencies.append(
                _dependency_status(
                    "stt_worker",
                    "missing",
                    detail="STT_REMOTE_URL is not configured",
                )
            )
        else:
            import httpx
            try:
                with httpx.Client(timeout=2.0) as client:
                    resp = client.get(f"{settings.stt_remote_url.rstrip('/')}/health")
                    if resp.status_code == 200:
                        dependencies.append(
                            _dependency_status(
                                "stt_worker",
                                "ready",
                                detail=f"remote worker healthy: {settings.stt_remote_url}",
                            )
                        )
                    else:
                        dependencies.append(
                            _dependency_status(
                                "stt_worker",
                                "degraded",
                                detail=f"remote worker returned status code {resp.status_code}",
                            )
                        )
            except Exception as exc:
                dependencies.append(
                    _dependency_status(
                        "stt_worker",
                        "degraded",
                        detail=f"remote worker unreachable: {exc}",
                    )
                )
    else:
        dependencies.append(
            _dependency_status(
                "stt_worker",
                "ready",
                required=False,
                detail=f"{stt_provider} provider",
            )
        )

    ready = all(
        dep.status == "ready" or not dep.required
        for dep in dependencies
    )
    return ReadinessResponse(
        status="ready" if ready else "degraded",
        ready=ready,
        checked_at=datetime.now(timezone.utc),
        mode="compatibility",
        legacy_token_accepted=True,
        missing_scoped_tokens=missing_tokens,
        dependencies=dependencies,
    )


def _apply_settings_patch(state: AppState, user_id: int, patch: SettingsPatch) -> UserSettings:
    svc = state.settings_service
    if patch.reset_conversation:
        return svc.reset_conversation(user_id)
    if patch.clear_awaiting_topic_change_opener:
        return svc.clear_awaiting_topic_change_opener(user_id)
    if patch.begin_custom_topic:
        return svc.begin_custom_topic(user_id)
    if patch.custom_topic is not None:
        return svc.set_custom_topic(user_id, patch.custom_topic)
    if patch.level is not None:
        return svc.set_level(user_id, patch.level)
    if patch.topic is not None:
        return svc.set_topic(user_id, patch.topic)
    if patch.corrections is not None:
        return svc.set_corrections(user_id, patch.corrections)
    if patch.reply_mode is not None:
        return svc.set_reply_mode(user_id, patch.reply_mode)
    if patch.voice_speed is not None:
        return svc.set_voice_speed(user_id, patch.voice_speed)
    if patch.pronouns is not None:
        return svc.set_pronouns(user_id, patch.pronouns)
    if patch.ui_lang is not None:
        return svc.set_ui_language(user_id, patch.ui_lang)
    if patch.explanation_lang is not None:
        return svc.set_explanation_language(user_id, patch.explanation_lang)
    if patch.explanations_in_your_language is not None:
        return svc.set_explanations_in_your_language(
            user_id, patch.explanations_in_your_language
        )
    if patch.pending_action is not None:
        return svc.set_pending_action(user_id, patch.pending_action)
    settings = svc.get_settings(user_id)
    if patch.session_topic_text is not None:
        settings.session_topic_text = patch.session_topic_text
    if patch.corrections_explicit is not None:
        settings.corrections_explicit = patch.corrections_explicit
    if patch.awaiting_topic_change_opener is not None:
        settings.awaiting_topic_change_opener = patch.awaiting_topic_change_opener
    if any(
        v is not None
        for v in (
            patch.session_topic_text,
            patch.corrections_explicit,
            patch.awaiting_topic_change_opener,
        )
    ):
        state.store.save_settings(settings)
    return settings


def create_app(state: AppState) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        yield
        state.store.close()

    from fastapi.middleware.cors import CORSMiddleware

    origins = state.settings.allowed_origins
    app = FastAPI(title="Chatty REST API", version="0.4.0", lifespan=lifespan)
    app.state.chatty = state

    app.add_middleware(
        CORSMiddleware,
        allow_origins=origins if origins else ["http://localhost:5173", "http://localhost:3000"],
        allow_origin_regex=r"^https?://localhost:\d+$" if not origins else None,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["Authorization", "Content-Type"],
    )

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        return HealthResponse(status="ok")

    @app.get("/ready", response_model=ReadinessResponse)
    async def readiness(
        response: Response,
        s: AppState = Depends(get_state),
    ) -> ReadinessResponse:
        result = _build_readiness_response(s)
        if not result.ready:
            response.status_code = 503
        return result

    v1 = APIRouter(dependencies=[Depends(require_api_token)])

    @v1.get("/bot/meta", response_model=BotMetaResponse)
    async def bot_meta(s: AppState = Depends(get_state)) -> BotMetaResponse:
        ids = sorted(s.runtime_config.admin_telegram_ids)
        return BotMetaResponse(admin_telegram_ids=list(ids))

    @v1.post("/users/{user_id}/upsert", deprecated=True)
    async def upsert_user(
        user_id: int,
        body: UpsertUserRequest,
        s: AppState = Depends(get_state),
    ):
        user = s.store.upsert_user(
            user_id, username=body.username, first_name=body.first_name
        )
        _track_event(
            s,
            event_name="user.seen",
            source_service="chatty-telegram",
            user_id=user_id,
            metadata={
                "username_present": body.username is not None,
                "first_name_present": body.first_name is not None,
            },
        )
        return user

    @v1.get("/users/{user_id}/access", response_model=AccessResponse)
    async def check_access(
        user_id: int,
        check: str = Query("general"),
        s: AppState = Depends(get_state),
    ) -> AccessResponse:
        billable = check == "billable"
        user = s.store.get_user(user_id)
        if user is None:
            s.store.upsert_user(user_id)
        return _access_response(s, user_id, billable=billable)

    @v1.get("/users/{user_id}/settings", response_model=UserSettings)
    async def get_settings(user_id: int, s: AppState = Depends(get_state)) -> UserSettings:
        return s.settings_service.get_settings(user_id)

    @v1.patch("/users/{user_id}/settings", response_model=UserSettings)
    async def patch_settings(
        user_id: int,
        body: SettingsPatch,
        s: AppState = Depends(get_state),
    ) -> UserSettings:
        try:
            before = s.settings_service.get_settings(user_id)
            updated = _apply_settings_patch(s, user_id, body)
            key = _settings_patch_key(body)
            if key:
                _track_event(
                    s,
                    event_name="settings.changed",
                    source_service="chatty-telegram",
                    user_id=user_id,
                    metadata={
                        "setting_key": key,
                        "old_value": str(getattr(before, key, "")),
                        "new_value": str(getattr(updated, key, "")),
                        "source": "api",
                    },
                )
            return updated
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @v1.post("/users/{user_id}/settings/reset-conversation", response_model=UserSettings)
    async def reset_conversation(
        user_id: int, s: AppState = Depends(get_state)
    ) -> UserSettings:
        return s.settings_service.reset_conversation(user_id)

    @v1.post("/messages", response_model=MessageApiResponse)
    async def process_message(
        body: ProcessMessageRequest,
        user_id: int = Query(...),
        s: AppState = Depends(get_state),
    ) -> MessageApiResponse:
        if len(body.text) > s.runtime_config.max_message_chars:
            raise HTTPException(status_code=413, detail="Message text too large")
        request_id = body.request_id or uuid.uuid4().hex
        idempotency_key = body.idempotency_key or request_id
        max_budget = s.runtime_config.practice_turn_max_budget_ms
        caller_timeout = body.caller_timeout_ms
        composed_budget = (
            min(caller_timeout, max_budget)
            if caller_timeout is not None and caller_timeout > 0
            else max_budget
        )
        request_context = RequestContext.for_operation(
            request_id=request_id,
            operation="practice_message",
            caller="rest-client",
            user_id=user_id,
            caller_timeout_ms=composed_budget,
        )
        practice_turn_id: int | None = None
        idempotent_replay = False
        practice_turn_status: str | None = None
        user = s.store.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        if body.record_usage:
            event: UsageEventType = (
                "voice_message" if body.input_source == "voice" else "message"
            )
            admission = s.access_control.admit_billable_usage(
                user,
                event,
                input_source=body.input_source,
                request_id=request_id,
                idempotency_key=idempotency_key,
            )
            practice_turn_id = int(admission["id"])
            request_context.practice_turn_id = practice_turn_id
            idempotent_replay = bool(admission.get("idempotent_replay"))
            practice_turn_status = str(admission["status"])
            if not admission.get("allowed"):
                if idempotent_replay and practice_turn_status in {
                    "completed",
                    "degraded",
                    "failed",
                    "refunded",
                }:
                    replay = s.store.get_practice_replay_summary(
                        practice_turn_id=practice_turn_id,
                        only_retained=True,
                    )
                    if replay is not None:
                        return _response_from_replay_summary(
                            replay,
                            request_id=request_id,
                            practice_turn_id=practice_turn_id,
                            practice_turn_status=practice_turn_status,
                        )
                    return MessageApiResponse(
                        request_id=request_id,
                        practice_turn_id=practice_turn_id,
                        practice_turn_status=practice_turn_status,
                        idempotent_replay=True,
                        replay_status="expired",
                    )
                raise HTTPException(
                    status_code=403,
                    detail={
                        "reason": admission.get("reason", "rate_limited"),
                        "reset_at": admission.get("reset_at"),
                        "limit_window": admission.get("limit_window"),
                        "request_id": request_id,
                        "practice_turn_id": practice_turn_id,
                    },
                )
            _track_event(
                s,
                event_name="practice.admitted",
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                metadata={"input_source": body.input_source, "status": "admitted"},
            )
        else:
            access = s.access_control.check_billable(user)
            if not access.allowed:
                raise HTTPException(status_code=403, detail=access.reason)
        settings = s.settings_service.get_settings(user_id)
        correction_mode = s.settings_service.effective_correction_mode(settings)
        if body.correction_mode:
            correction_mode = body.correction_mode
        try:
            response = await s.message_service.handle_user_message(
                user_id,
                body.text,
                settings,
                correction_mode,
                input_source=body.input_source,
                stt_ms=body.stt_ms,
                request_context=request_context,
            )
        except Exception as exc:
            logger.exception("Message pipeline failed for user %s", user_id)
            if practice_turn_id is not None:
                s.store.update_practice_turn_outcome(
                    practice_turn_id,
                    status="failed",
                    latency_ms=None,
                    error_type=type(exc).__name__,
                )
                s.store.upsert_practice_replay_summary(
                    practice_turn_id=practice_turn_id,
                    request_id=request_id,
                    user_id=user_id,
                    status="failed",
                    safe_fallback_text="Practice request failed before a reply was available.",
                    metadata={"error_type": type(exc).__name__},
                    retained_until=_retained_until_for_replay(s),
                )
                _track_event(
                    s,
                    event_name="practice.outcome",
                    source_service="chatty-rest",
                    user_id=user_id,
                    request_id=request_id,
                    practice_turn_id=practice_turn_id,
                    metadata={
                        "input_source": body.input_source,
                        "status": "failed",
                        "latency_bucket": "unknown",
                        "error_type": type(exc).__name__,
                    },
                )
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        _apply_response_limits(response, s.runtime_config)
        s.store.insert_chat_turn(
            user_id=user_id,
            input_source=body.input_source,
            user_content=body.text,
            ai_reply_text=response.reply,
            correction=response.correction.model_dump(mode="json") if response.correction else None,
            has_audio=response.reply_audio is not None,
            practice_turn_id=practice_turn_id,
            source_platform=body.source_platform,
        )
        if practice_turn_id is not None:
            is_degraded = response.tts_failed or response.voice_degraded
            practice_turn_status = "degraded" if is_degraded else "completed"
            s.store.update_practice_turn_outcome(
                practice_turn_id,
                status=practice_turn_status,
                latency_ms=response.timings.total_ms,
                correction_succeeded=response.correction is not None,
                tts_succeeded=not is_degraded,
            )
            s.store.upsert_practice_replay_summary(
                practice_turn_id=practice_turn_id,
                request_id=request_id,
                user_id=user_id,
                status=practice_turn_status,
                reply_text=response.reply,
                correction_payload=response.correction.model_dump(mode="json")
                if response.correction
                else {},
                tts_degradation_state="tts_failed" if response.tts_failed else ("timeout_degraded" if response.voice_degraded else "none"),
                timings=response.timings.model_dump(mode="json"),
                metadata={"input_source": body.input_source},
                retained_until=_retained_until_for_replay(s),
            )
            _track_event(
                s,
                event_name="practice.outcome",
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                metadata={
                    "input_source": body.input_source,
                    "status": practice_turn_status,
                    "latency_bucket": _latency_bucket(response.timings.total_ms),
                    "latency_ms": response.timings.total_ms,
                    "correction_succeeded": response.correction is not None,
                    "tts_succeeded": not is_degraded,
                },
            )
        _track_event(
            s,
            event_name="message.sent",
            source_service="chatty-rest",
            user_id=user_id,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            metadata={
                "input_source": body.input_source,
                "record_usage": body.record_usage,
                "stt_ms": body.stt_ms,
                "correction_mode": correction_mode,
            },
        )
        if response.timings.correction_ms is not None:
            _track_event(
                s,
                event_name="correction.completed",
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                metadata={
                    "model": "",
                    "latency_ms": response.timings.correction_ms,
                    "mistake_count": len(response.correction.mistakes)
                    if response.correction
                    else 0,
                    "status": "ok",
                },
            )
        return MessageApiResponse.from_message_response(
            response,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            practice_turn_status=practice_turn_status,
            idempotent_replay=idempotent_replay,
        )

    @v1.post("/messages/opener", response_model=MessageApiResponse)
    async def generate_opener(
        user_id: int = Query(...),
        s: AppState = Depends(get_state),
    ) -> MessageApiResponse:
        request_id = uuid.uuid4().hex
        request_context = RequestContext.for_operation(
            request_id=request_id,
            operation="conversation_opener",
            caller="rest-client",
            user_id=user_id,
        )
        settings = s.settings_service.get_settings(user_id)
        try:
            response = await s.message_service.generate_opener(
                user_id,
                settings,
                request_context=request_context,
            )
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        _apply_response_limits(response, s.runtime_config)
        return MessageApiResponse.from_message_response(response, request_id=request_id)

    @v1.post("/voice/transcribe", response_model=TranscribeResponse)
    async def transcribe_voice(
        user_id: int = Query(...),
        chat_id: int | None = Query(None),
        message_id: int | None = Query(None),
        voice_file_id: str | None = Query(None),
        request_id: str | None = Query(None),
        file: UploadFile = File(...),
        s: AppState = Depends(get_state),
    ) -> TranscribeResponse:
        request_id = request_id or uuid.uuid4().hex
        audio_bytes = await file.read()
        if len(audio_bytes) > s.runtime_config.max_voice_bytes:
            raise HTTPException(status_code=413, detail="Voice payload too large")
        staged_key: str | None = None
        audio_store = getattr(s, "audio_store", None)
        if audio_store is not None:
            try:
                staged = audio_store.put(
                    audio_bytes, file.content_type or "application/octet-stream"
                )
                staged_key = staged.key
                audio_bytes = audio_store.get(staged_key)
            except Exception as exc:
                logger.exception("Temporary audio staging failed")
                raise HTTPException(
                    status_code=502,
                    detail="Temporary audio storage is unavailable",
                ) from exc
        previous = s.store.get_last_assistant_message(user_id)
        try:
            result = await s.stt_provider.transcribe(
                audio_bytes,
                filename=file.filename,
                content_type=file.content_type,
                language="sl",
                user_id=user_id,
                previous_assistant_message=previous,
                request_id=request_id,
            )
        except STTProviderError as exc:
            s.store.log_integration_error(
                user_id=user_id,
                step="voice.transcribe",
                provider=s.runtime_config.stt_provider,
                error_type=type(exc).__name__,
                error_message=str(exc),
                details=getattr(exc, "raw_response", None),
                request_id=request_id,
            )
            raise HTTPException(status_code=502, detail=_STT_FAILURE_MESSAGE) from exc
        finally:
            if staged_key is not None:
                try:
                    audio_store.delete(staged_key)
                except Exception:
                    logger.exception(
                        "Temporary audio deletion failed key=%s", staged_key
                    )
        if len(result.text) > s.runtime_config.max_transcript_chars:
            raise HTTPException(status_code=413, detail="Transcript too large")
        if chat_id is not None and message_id is not None and voice_file_id:
            s.store.put_voice_transcript_meta(
                chat_id=chat_id,
                message_id=message_id,
                user_id=user_id,
                transcript_text=result.text,
                voice_file_id=voice_file_id,
            )
        _track_event(
            s,
            event_name="voice.transcribed",
            source_service="chatty-rest",
            user_id=user_id,
            metadata={
                "latency_ms": result.latency_ms,
                "provider": s.runtime_config.stt_provider,
                "model": s.runtime_config.stt_model,
                "audio_size": len(audio_bytes),
            },
        )
        return TranscribeResponse(
            text=result.text,
            latency_ms=result.latency_ms,
            chat_id=chat_id,
            message_id=message_id,
            request_id=request_id,
        )

    @v1.put("/voice-replies/{chat_id}/{message_id}/transcription")
    async def put_voice_reply_transcription(
        chat_id: int,
        message_id: int,
        body: VoiceTranscriptionPut,
        s: AppState = Depends(get_state),
    ) -> dict[str, str]:
        s.store.put_voice_transcription(
            chat_id, message_id, body.text, ttl_seconds=body.ttl_seconds
        )
        return {"status": "ok"}

    @v1.get("/voice-replies/{chat_id}/{message_id}/transcription")
    async def get_voice_reply_transcription(
        chat_id: int,
        message_id: int,
        s: AppState = Depends(get_state),
    ) -> dict[str, str | None]:
        return {"text": s.store.get_voice_transcription(chat_id, message_id)}

    @v1.post("/stt-reports")
    async def create_stt_report(body: SttReportCreate, s: AppState = Depends(get_state)):
        existing = s.store.get_stt_report_by_message(body.chat_id, body.message_id)
        if existing is not None:
            return existing
        created = s.store.insert_stt_report(
            user_id=body.user_id,
            chat_id=body.chat_id,
            message_id=body.message_id,
            transcript_text=body.transcript_text,
            voice_file_id=body.voice_file_id,
        )
        if not created:
            existing = s.store.get_stt_report_by_message(body.chat_id, body.message_id)
            return existing
        return {"status": "created"}

    @v1.get("/admin/dashboard", response_model=DashboardResponse)
    async def admin_dashboard(s: AppState = Depends(get_state)) -> DashboardResponse:
        distributions = {
            key: s.store.settings_distribution(key) for key in _SETTINGS_DISTRIBUTION_KEYS
        }
        return DashboardResponse(
            dau=s.store.count_active_users(1),
            wau=s.store.count_active_users(7),
            mau=s.store.count_active_users(30),
            total_users=s.store.count_total_users(),
            new_users_7d=s.store.count_new_users(7),
            messages_today=s.store.count_messages_today(),
            settings_distributions=distributions,
            usage_mix=s.store.usage_event_mix(7),
            retention=s.store.retention_cohorts(30),
            product_metrics=s.store.product_metrics(30),
            bot_private=s.runtime_config.bot_private,
        )

    @v1.get("/admin/costs", response_model=CostsResponse)
    async def admin_costs(
        days: int = 30,
        s: AppState = Depends(get_state),
    ) -> CostsResponse:
        return CostsResponse(**await build_cost_report(s.settings, s.store, days=days))

    @v1.get("/admin/users", response_model=UserListResponse)
    async def admin_users(
        search: str = "",
        sort: str = "last_message_at",
        order: str = "desc",
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> UserListResponse:
        offset = max(0, page - 1) * limit
        rows, total = s.store.list_users(
            search=search, sort=sort, order=order, limit=limit, offset=offset
        )
        return UserListResponse(users=rows, total=total)

    @v1.get("/admin/users/{user_id}", response_model=UserDetailResponse)
    async def admin_user_detail(
        user_id: int, s: AppState = Depends(get_state)
    ) -> UserDetailResponse:
        user = s.store.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        recent_turns, _next_cursor = s.store.get_chat_history(user_id, limit=50)
        return UserDetailResponse(
            user=user,
            settings=s.store.get_or_create_settings(user_id),
            total_messages=s.store.count_user_messages(user_id),
            recent_turns=recent_turns,
        )

    @v1.post("/admin/users/{user_id}/ban")
    async def admin_ban_user(
        user_id: int, body: BanRequest, s: AppState = Depends(get_state)
    ) -> dict[str, str]:
        if body.ban_type == "permanent":
            s.store.set_ban(user_id, ban_status="permanent", ban_until=None)
        else:
            until = datetime.now(timezone.utc) + timedelta(hours=body.ban_hours)
            s.store.set_ban(user_id, ban_status="temporary", ban_until=until)
        return {"status": "ok"}

    @v1.post("/admin/users/{user_id}/unban")
    async def admin_unban_user(user_id: int, s: AppState = Depends(get_state)) -> dict[str, str]:
        s.store.clear_ban(user_id)
        return {"status": "ok"}

    @v1.get("/config")
    async def get_config(s: AppState = Depends(get_state)) -> dict[str, str]:
        return s.store.get_all_config()

    @v1.put("/config")
    async def put_config(body: ConfigPut, s: AppState = Depends(get_state)) -> dict[str, str]:
        for key, value in body.values.items():
            if key in SECRET_CONFIG_KEYS:
                raise HTTPException(status_code=400, detail=f"Secret config key rejected: {key}")
            metadata = s.store.get_config_metadata(key)
            if metadata is None:
                raise HTTPException(status_code=400, detail=f"Unknown config key: {key}")
            try:
                validated = validate_config_value(metadata, value)
            except (TypeError, ValueError) as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            old_value = s.store.get_config(key)
            s.store.set_config(key, validated)
            s.store.insert_audit_log(
                actor="admin",
                action="config.updated",
                target_type="config",
                target_key=key,
                old_value_summary={"value": old_value},
                new_value_summary={"value": validated},
                source="api",
            )
            _track_event(
                s,
                event_name="admin.config.updated",
                source_service="chatty-admin",
                metadata={"key": key, "source": "api"},
            )
        s.runtime_config.invalidate()
        return s.store.get_all_config()

    @v1.get("/config/metadata", response_model=ConfigMetadataResponse)
    async def get_config_metadata(
        s: AppState = Depends(get_state),
    ) -> ConfigMetadataResponse:
        return ConfigMetadataResponse(items=s.store.list_config_metadata())

    @v1.get("/admin/runtime", response_model=RuntimeConfigResponse)
    async def admin_runtime(s: AppState = Depends(get_state)) -> RuntimeConfigResponse:
        return _runtime_snapshot(s.runtime_config)

    @v1.get("/admin/ops/readiness", response_model=ReadinessResponse)
    async def admin_ops_readiness(
        response: Response,
        s: AppState = Depends(get_state),
    ) -> ReadinessResponse:
        result = _build_readiness_response(s)
        if not result.ready:
            response.status_code = 503
        return result

    @v1.get("/admin/ops/health", response_model=AdminOperationalHealthResponse)
    async def admin_ops_health(
        days: int = 7,
        s: AppState = Depends(get_state),
    ) -> AdminOperationalHealthResponse:
        days = max(1, min(days, 90))
        return AdminOperationalHealthResponse(
            readiness=_build_readiness_response(s),
            architecture_health=s.store.architecture_health(days=days),
            retention=s.store.retention_operations_status(),
            rollups=s.store.rollup_operations_status(),
            data_sources={
                "architecture_health": "bounded_indexed_queries",
                "dashboard": "mixed",
            },
        )

    @v1.get("/admin/ops/request-trace", response_model=RequestTraceResponse)
    async def admin_request_trace(
        request_id: str = Query(...),
        s: AppState = Depends(get_state),
    ) -> RequestTraceResponse:
        return RequestTraceResponse(**s.store.get_request_trace(request_id))

    @v1.get("/admin/stt-reports", response_model=SttReportsResponse)
    async def admin_stt_reports(
        status: str = "",
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> SttReportsResponse:
        status_filter = status.strip() or None
        offset = max(0, page - 1) * limit
        reports, total = s.store.list_stt_reports(
            status=status_filter, limit=limit, offset=offset
        )
        return SttReportsResponse(reports=reports, total=total)

    @v1.post("/admin/stt-reports/{report_id}/process")
    async def admin_process_stt_report(
        report_id: int, s: AppState = Depends(get_state)
    ) -> dict[str, str]:
        s.store.mark_stt_report_processed(report_id)
        return {"status": "ok"}

    @v1.get("/admin/integration-errors", response_model=IntegrationErrorsResponse)
    async def admin_integration_errors(
        days: int = 7,
        step: str = "",
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> IntegrationErrorsResponse:
        days = max(1, min(days, 90))
        step_filter = step.strip() or None
        offset = max(0, page - 1) * limit
        errors, total = s.store.list_integration_errors(
            days=days, step=step_filter, limit=limit, offset=offset
        )
        return IntegrationErrorsResponse(
            errors=errors,
            total=total,
            step_totals=s.store.integration_error_step_totals(days=days),
            grouped_stats=s.store.integration_error_stats(days=days),
            fallback_warnings=s.store.integration_fallback_warnings(days=days),
            architecture_health=s.store.architecture_health(days=days),
        )

    @v1.post("/admin/stt-eval/run")
    async def run_stt_eval(
        background_tasks: BackgroundTasks,
        body: dict,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        models = body.get("models", [])
        if not models:
            raise HTTPException(status_code=400, detail="Models list is required")

        run_id = s.store.create_stt_eval_run()

        from chatty_rest.core.eval_runner import run_stt_eval_benchmark

        background_tasks.add_task(
            run_stt_eval_benchmark,
            settings=s.settings,
            store=s.store,
            models=models,
            run_id=run_id,
        )
        return {"status": "ok", "run_id": run_id}

    @v1.get("/admin/stt-eval/runs")
    async def list_stt_eval_runs(
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        offset = max(0, page - 1) * limit
        runs, total = s.store.list_stt_eval_runs(limit=limit, offset=offset)
        return {"runs": runs, "total": total}

    @v1.get("/admin/stt-eval/runs/{run_id}")
    async def get_stt_eval_run(
        run_id: int,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        models = s.store.get_stt_eval_run_models(run_id)
        with s.store._connect() as conn:
            row = conn.execute("SELECT status FROM stt_eval_runs WHERE id = %s", (run_id,)).fetchone()
        status = row["status"] if row else "unknown"
        return {"run_id": run_id, "models": models, "status": status}

    @v1.get("/admin/stt-eval/runs/{run_id}/model/{provider_name}/{model_name:path}")
    async def get_stt_eval_run_model_items(
        run_id: int,
        provider_name: str,
        model_name: str,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        items = s.store.get_stt_eval_run_model_items(run_id, provider_name, model_name)
        return {
            "run_id": run_id,
            "provider": provider_name,
            "model": model_name,
            "items": items,
        }

    @v1.post("/admin/stt-eval/items/{item_id}/retest")
    async def retest_stt_eval_item(
        item_id: int,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        item = s.store.get_stt_eval_item(item_id)
        if not item:
            raise HTTPException(status_code=404, detail="Item not found")

        from pathlib import Path

        samples_dir = Path(__file__).resolve().parents[2] / "eval" / "stt_samples"
        if not samples_dir.is_dir():
            samples_dir = Path.cwd() / "eval" / "stt_samples"

        audio_file = samples_dir / item["audio_file"]
        if not audio_file.is_file():
            raise HTTPException(
                status_code=404,
                detail=f"Audio file {item['audio_file']} not found on disk",
            )

        from chatty_rest.core.eval_runner import get_stt_provider
        from chatty_rest.core.eval_metrics import calculate_wer, calculate_cer
        from chatty_rest.core.eval_helpers import calculate_semantic_score
        from chatty_rest.llm.factory import create_provider as create_llm_provider

        try:
            provider = get_stt_provider(
                item["provider"], item["model"], s.settings, s.store
            )
            audio_bytes = audio_file.read_bytes()

            result = await provider.transcribe(
                audio_bytes,
                filename=audio_file.name,
                content_type=None,
                language="sl",
            )
            transcription = result.text
            latency_ms = result.latency_ms

            wer = calculate_wer(item["ground_truth"], transcription)
            cer = calculate_cer(item["ground_truth"], transcription)

            llm_provider = create_llm_provider(s.settings, s.store)
            semantic_score = await calculate_semantic_score(
                item["ground_truth"], transcription, llm_provider
            )

            s.store.update_stt_eval_item(
                item_id=item_id,
                transcription=transcription,
                raw_response=result.raw_response,
                latency_ms=latency_ms,
                error_message=None,
                status="success",
                wer=wer,
                cer=cer,
                semantic_score=semantic_score,
            )
            status_result = "success"
            error_message = None
        except Exception as exc:
            logger.exception("STT retest item failed")
            s.store.update_stt_eval_item(
                item_id=item_id,
                transcription=None,
                raw_response=getattr(exc, "raw_response", None),
                latency_ms=None,
                error_message=str(exc),
                status="failure",
                wer=None,
                cer=None,
                semantic_score=None,
            )
            status_result = "failure"
            error_message = str(exc)
            wer = cer = semantic_score = latency_ms = transcription = None

        return {
            "status": "ok",
            "item": {
                "id": item_id,
                "status": status_result,
                "transcription": transcription,
                "latency_ms": latency_ms,
                "wer": wer,
                "cer": cer,
                "semantic_score": semantic_score,
                "error_message": error_message,
            },
        }

    @v1.get("/admin/stt-eval/latest")
    async def get_stt_eval_latest(
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        latest_evals = s.store.get_latest_eval_for_models()
        return {"latest_evals": latest_evals}

    @v1.get("/admin/stt-eval/history/{provider_name}/{model_name:path}")
    async def get_stt_eval_model_history(
        provider_name: str,
        model_name: str,
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        history = s.store.get_model_history(provider_name, model_name)
        return {
            "provider": provider_name,
            "model": model_name,
            "history": history,
        }

    @v1.get("/admin/stt-eval/gemini-models")
    async def get_gemini_models(
        s: AppState = Depends(get_state),
    ) -> dict[str, Any]:
        if not s.settings.gemini_api_key:
            raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not configured")

        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                response = await client.get(
                    "https://generativelanguage.googleapis.com/v1beta/models",
                    params={"key": s.settings.gemini_api_key},
                )
                response.raise_for_status()
        except httpx.HTTPStatusError as exc:
            detail = exc.response.text.strip() or f"Gemini models API HTTP {exc.response.status_code}"
            raise HTTPException(status_code=502, detail=detail) from exc
        except httpx.RequestError as exc:
            raise HTTPException(status_code=502, detail="Gemini models API request failed") from exc

        payload = response.json()
        models = []
        for item in payload.get("models", []):
            name = str(item.get("name", "")).strip()
            if not name:
                continue
            short_name = name.removeprefix("models/")
            models.append(
                {
                    "name": name,
                    "short_name": short_name,
                    "display_name": item.get("displayName") or short_name,
                    "description": item.get("description") or "",
                    "supported_generation_methods": item.get("supportedGenerationMethods") or [],
                }
            )

        models.sort(key=lambda row: row["short_name"])
        return {
            "models": models,
            "total": len(models),
        }


    @v1.post("/analytics/events", response_model=AnalyticsEventCreateResponse)
    async def create_analytics_event(
        body: AnalyticsEventCreate,
        s: AppState = Depends(get_state),
    ) -> AnalyticsEventCreateResponse:
        try:
            event_id = s.analytics.track(
                event_name=body.event_name,
                occurred_at=body.occurred_at,
                source_service=body.source_service,
                user_id=body.user_id,
                request_id=body.request_id,
                practice_turn_id=body.practice_turn_id,
                feature_key=body.feature_key,
                experiment_key=body.experiment_key,
                variant_key=body.variant_key,
                assignment_id=body.assignment_id,
                integration_error_id=body.integration_error_id,
                metadata=body.metadata,
            )
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        return AnalyticsEventCreateResponse(id=event_id)

    @v1.get("/admin/analytics/events", response_model=AnalyticsEventsResponse)
    async def admin_analytics_events(
        days: int = 7,
        event_name: str = "",
        user_id: int | None = None,
        feature_key: str = "",
        experiment_key: str = "",
        variant_key: str = "",
        source_service: str = "",
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> AnalyticsEventsResponse:
        days = max(1, min(days, 365))
        limit = max(1, min(limit, 200))
        offset = max(0, page - 1) * limit
        events, total = s.store.list_analytics_events(
            days=days,
            event_name=event_name.strip() or None,
            user_id=user_id,
            feature_key=feature_key.strip() or None,
            experiment_key=experiment_key.strip() or None,
            variant_key=variant_key.strip() or None,
            source_service=source_service.strip() or None,
            limit=limit,
            offset=offset,
        )
        return AnalyticsEventsResponse(events=events, total=total)

    @v1.get(
        "/features/{feature_key}/evaluate",
        response_model=FeatureEvaluationResponse,
    )
    async def evaluate_feature(
        feature_key: str,
        user_id: int = Query(...),
        s: AppState = Depends(get_state),
    ) -> FeatureEvaluationResponse:
        decision = s.rollouts.evaluate(user_id=user_id, feature_key=feature_key)
        return _feature_decision_response(decision)

    @v1.post(
        "/features/{feature_key}/exposures",
        response_model=FeatureExposureResponse,
    )
    async def record_feature_exposure(
        feature_key: str,
        body: FeatureExposureCreate,
        s: AppState = Depends(get_state),
    ) -> FeatureExposureResponse:
        decision = s.rollouts.evaluate(user_id=body.user_id, feature_key=feature_key)
        exposure_id = s.rollouts.record_exposure(
            user_id=body.user_id,
            decision=decision,
            request_id=body.request_id,
            surface=body.surface,
            metadata=body.metadata,
        )
        return FeatureExposureResponse(
            exposure_id=exposure_id,
            decision=_feature_decision_response(decision),
        )

    @v1.get("/admin/feature-flags", response_model=FeatureFlagsResponse)
    async def admin_feature_flags(
        include_archived: bool = False,
        s: AppState = Depends(get_state),
    ) -> FeatureFlagsResponse:
        return FeatureFlagsResponse(
            flags=s.store.list_feature_flags(include_archived=include_archived)
        )

    @v1.put("/admin/feature-flags/{feature_key}")
    async def admin_put_feature_flag(
        feature_key: str,
        body: FeatureFlagPut,
        s: AppState = Depends(get_state),
    ) -> dict:
        flag = s.store.upsert_feature_flag(
            key=feature_key,
            name=body.name,
            description=body.description,
            enabled=body.enabled,
            rollout_percentage=body.rollout_percentage,
            targeting_rules=body.targeting_rules,
            default_variant_key=body.default_variant_key,
            owner=body.owner,
            assignment_salt=body.assignment_salt,
        )
        s.store.insert_audit_log(
            actor="admin",
            action="feature_flag.updated",
            target_type="feature_flag",
            target_key=feature_key,
            new_value_summary={
                "enabled": body.enabled,
                "rollout_percentage": body.rollout_percentage,
            },
            source="api",
        )
        s.rollouts.invalidate()
        _track_event(
            s,
            event_name="admin.flag.updated",
            source_service="chatty-admin",
            feature_key=feature_key,
            metadata={"feature_key": feature_key, "action": "updated"},
        )
        return flag

    @v1.post("/admin/feature-flags/{feature_key}/archive")
    async def admin_archive_feature_flag(
        feature_key: str,
        s: AppState = Depends(get_state),
    ) -> dict[str, str]:
        s.store.archive_feature_flag(feature_key)
        s.store.insert_audit_log(
            actor="admin",
            action="feature_flag.archived",
            target_type="feature_flag",
            target_key=feature_key,
            source="api",
        )
        s.rollouts.invalidate()
        return {"status": "ok"}

    @v1.get(
        "/admin/feature-flags/{feature_key}/overrides",
        response_model=FeatureOverridesResponse,
    )
    async def admin_feature_overrides(
        feature_key: str,
        s: AppState = Depends(get_state),
    ) -> FeatureOverridesResponse:
        return FeatureOverridesResponse(
            overrides=s.store.list_feature_overrides(feature_key)
        )

    @v1.put("/admin/feature-flags/{feature_key}/overrides")
    async def admin_put_feature_override(
        feature_key: str,
        body: FeatureOverridePut,
        s: AppState = Depends(get_state),
    ) -> dict:
        override = s.store.upsert_feature_override(
            feature_key=feature_key,
            user_id=body.user_id,
            enabled=body.enabled,
            variant_key=body.variant_key,
            reason=body.reason,
            created_by="admin",
        )
        s.store.insert_audit_log(
            actor="admin",
            action="feature_override.updated",
            target_type="feature_flag",
            target_key=feature_key,
            new_value_summary={
                "user_id": body.user_id,
                "enabled": body.enabled,
                "variant_key": body.variant_key,
            },
            source="api",
        )
        s.rollouts.invalidate()
        return override

    @v1.get("/admin/experiments", response_model=ExperimentsResponse)
    async def admin_experiments(s: AppState = Depends(get_state)) -> ExperimentsResponse:
        return ExperimentsResponse(experiments=s.store.list_experiments())

    @v1.put("/admin/experiments/{experiment_key}")
    async def admin_put_experiment(
        experiment_key: str,
        body: ExperimentPut,
        s: AppState = Depends(get_state),
    ) -> dict:
        experiment = s.store.upsert_experiment(
            key=experiment_key,
            feature_key=body.feature_key,
            name=body.name,
            description=body.description,
            status=body.status,
            eligibility_rules=body.eligibility_rules,
            primary_metric_key=body.primary_metric_key,
            primary_event_name=body.primary_event_name,
            guardrail_metrics=body.guardrail_metrics,
            owner=body.owner,
            assignment_salt=body.assignment_salt,
        )
        s.store.insert_audit_log(
            actor="admin",
            action="experiment.updated",
            target_type="experiment",
            target_key=experiment_key,
            new_value_summary={
                "status": body.status,
                "feature_key": body.feature_key,
            },
            source="api",
        )
        s.rollouts.invalidate()
        _track_event(
            s,
            event_name="admin.experiment.updated",
            source_service="chatty-admin",
            feature_key=body.feature_key,
            experiment_key=experiment_key,
            metadata={"experiment_key": experiment_key, "action": "updated"},
        )
        return experiment

    @v1.put("/admin/experiments/{experiment_key}/variants/{variant_key}")
    async def admin_put_experiment_variant(
        experiment_key: str,
        variant_key: str,
        body: ExperimentVariantPut,
        s: AppState = Depends(get_state),
    ) -> dict:
        variant = s.store.upsert_experiment_variant(
            experiment_key=experiment_key,
            variant_key=variant_key,
            name=body.name,
            weight=body.weight,
            config=body.config,
        )
        s.rollouts.invalidate()
        return variant

    @v1.get(
        "/admin/experiments/{experiment_key}/variants",
        response_model=ExperimentVariantsResponse,
    )
    async def admin_experiment_variants(
        experiment_key: str,
        s: AppState = Depends(get_state),
    ) -> ExperimentVariantsResponse:
        return ExperimentVariantsResponse(
            variants=s.store.list_experiment_variants(experiment_key)
        )

    @v1.get(
        "/admin/experiments/{experiment_key}/report",
        response_model=ExperimentReportResponse,
    )
    async def admin_experiment_report(
        experiment_key: str,
        days: int = 30,
        s: AppState = Depends(get_state),
    ) -> ExperimentReportResponse:
        days = max(1, min(days, 365))
        return ExperimentReportResponse(
            variants=s.store.experiment_report(experiment_key, days=days)
        )

    @v1.get("/admin/audit-log", response_model=AuditLogResponse)
    async def admin_audit_log(
        days: int = 30,
        actor: str = "",
        target_type: str = "",
        target_key: str = "",
        action: str = "",
        page: int = 1,
        limit: int = 50,
        s: AppState = Depends(get_state),
    ) -> AuditLogResponse:
        days = max(1, min(days, 365))
        limit = max(1, min(limit, 200))
        offset = max(0, page - 1) * limit
        entries, total = s.store.list_audit_log(
            days=days,
            actor=actor.strip() or None,
            target_type=target_type.strip() or None,
            target_key=target_key.strip() or None,
            action=action.strip() or None,
            limit=limit,
            offset=offset,
        )
        return AuditLogResponse(entries=entries, total=total)

    # Public Auth endpoints (no static require_api_token dependency)
    @app.post("/v1/auth/telegram", response_model=TokenResponse)
    async def auth_telegram(
        body: TelegramAuthRequest,
        response: Response,
        s: AppState = Depends(get_state),
    ) -> TokenResponse:
        from chatty_rest.auth.telegram_verify import verify_telegram_login
        from chatty_rest.auth.tokens import issue_access_token, issue_refresh_token
        
        is_valid = verify_telegram_login(body.model_dump(), s.settings.telegram_bot_token)
        if not is_valid:
            raise HTTPException(status_code=401, detail="Unauthorized")
            
        user_id = s.store.resolve_or_create_identity(
            provider="telegram",
            provider_id=str(body.id),
            username=body.username,
            first_name=body.first_name,
        )
        
        access_token = issue_access_token(user_id, s.settings.jwt_secret, s.settings.jwt_algorithm)
        redis_limiter = s.access_control._redis
        redis_client = redis_limiter._client if redis_limiter is not None else None
        refresh_token = issue_refresh_token(user_id, redis_client)
        
        response.set_cookie(
            key="refresh_token",
            value=refresh_token,
            httponly=True,
            secure=True,
            samesite="lax",
            max_age=30 * 24 * 3600,
        )
        return TokenResponse(access_token=access_token, refresh_token=refresh_token)

    @app.post("/v1/auth/google", response_model=TokenResponse)
    async def auth_google(
        body: GoogleAuthRequest,
        response: Response,
        s: AppState = Depends(get_state),
    ) -> TokenResponse:
        from chatty_rest.auth.google_verify import verify_google_token
        from chatty_rest.auth.tokens import issue_access_token, issue_refresh_token
        
        redis_limiter = s.access_control._redis
        redis_client = redis_limiter._client if redis_limiter is not None else None

        try:
            payload = verify_google_token(body.id_token, s.settings.google_client_id, redis_client)
        except Exception as exc:
            raise HTTPException(status_code=401, detail=str(exc))
            
        sub = payload.get("sub")
        email = payload.get("email")
        first_name = payload.get("given_name") or payload.get("name")
        
        user_id = s.store.resolve_or_create_identity(
            provider="google",
            provider_id=sub,
            username=email,
            first_name=first_name,
        )
        
        access_token = issue_access_token(user_id, s.settings.jwt_secret, s.settings.jwt_algorithm)
        refresh_token = issue_refresh_token(user_id, redis_client)
        
        response.set_cookie(
            key="refresh_token",
            value=refresh_token,
            httponly=True,
            secure=True,
            samesite="lax",
            max_age=30 * 24 * 3600,
        )
        return TokenResponse(access_token=access_token, refresh_token=refresh_token)

    @app.post("/v1/auth/refresh", response_model=TokenResponse)
    async def auth_refresh(
        request: Request,
        response: Response,
        body: RefreshRequest = None,
        s: AppState = Depends(get_state),
    ) -> TokenResponse:
        from chatty_rest.auth.tokens import refresh_access_token
        
        refresh_token = request.cookies.get("refresh_token")
        if not refresh_token and body is not None:
            refresh_token = body.refresh_token
            
        if not refresh_token:
            raise HTTPException(status_code=401, detail="Missing refresh token")
            
        redis_limiter = s.access_control._redis
        redis_client = redis_limiter._client if redis_limiter is not None else None
        
        try:
            access_token, new_refresh_token = refresh_access_token(
                refresh_token,
                redis_client,
                s.settings.jwt_secret,
                s.settings.jwt_algorithm,
            )
        except Exception as exc:
            raise HTTPException(status_code=401, detail="Invalid refresh token") from exc
            
        response.set_cookie(
            key="refresh_token",
            value=new_refresh_token,
            httponly=True,
            secure=True,
            samesite="lax",
            max_age=30 * 24 * 3600,
        )
        return TokenResponse(access_token=access_token, refresh_token=new_refresh_token)

    # Authenticated Auth endpoints (registered on v1)
    @v1.post("/auth/telegram-service", response_model=TelegramServiceAuthResponse)
    async def auth_telegram_service(
        body: TelegramServiceAuthRequest,
        s: AppState = Depends(get_state),
    ) -> TelegramServiceAuthResponse:
        user_id = s.store.resolve_or_create_identity(
            provider="telegram",
            provider_id=str(body.telegram_id),
            username=body.username,
            first_name=body.first_name,
        )
        return TelegramServiceAuthResponse(user_id=user_id)

    @v1.post("/auth/logout")
    async def auth_logout(
        request: Request,
        response: Response,
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> dict[str, str]:
        from chatty_rest.auth.tokens import revoke_refresh_token
        
        refresh_token = request.cookies.get("refresh_token")
        if refresh_token:
            redis_limiter = s.access_control._redis
            redis_client = redis_limiter._client if redis_limiter is not None else None
            revoke_refresh_token(refresh_token, redis_client)
            
        response.delete_cookie(key="refresh_token")
        return {"status": "ok"}

    @v1.post("/auth/link")
    async def auth_link(
        body: LinkRequest,
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> dict[str, str]:
        if body.provider == "telegram" and body.telegram is not None:
            from chatty_rest.auth.telegram_verify import verify_telegram_login

            payload = body.telegram.model_dump()
            if not verify_telegram_login(payload, s.settings.telegram_bot_token):
                raise HTTPException(status_code=401, detail="Invalid Telegram assertion")
            provider_id = str(body.telegram.id)
        elif body.provider == "google" and body.id_token:
            from chatty_rest.auth.google_verify import verify_google_token

            redis_limiter = s.access_control._redis
            redis_client = redis_limiter._client if redis_limiter is not None else None
            try:
                payload = verify_google_token(
                    body.id_token, s.settings.google_client_id, redis_client
                )
            except Exception as exc:
                raise HTTPException(status_code=401, detail="Invalid Google assertion") from exc
            provider_id = str(payload["sub"])
        else:
            raise HTTPException(status_code=400, detail="Fresh provider assertion required")
        s.store.link_identity(user_id, body.provider, provider_id)
        return {"status": "ok"}

    # User details and history (JWT-authenticated)
    @v1.get("/users/me", response_model=UserMeResponse)
    async def users_me(
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> UserMeResponse:
        user = s.store.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
        providers = s.store.get_linked_providers(user_id)
        return UserMeResponse(
            user_id=user.id,
            created_at=user.first_seen_at,
            last_seen_at=user.last_seen_at,
            is_admin=user.is_admin,
            linked_providers=providers,
        )

    @v1.get("/users/me/history", response_model=HistoryResponse)
    async def users_me_history(
        limit: int = 50,
        before: int | None = None,
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> HistoryResponse:
        turns, next_cursor = s.store.get_chat_history(user_id, limit, before)
        formatted_turns = [
            ChatTurnResponse(
                id=turn["id"],
                user_content=turn["user_content"],
                input_source=turn["input_source"],
                source_platform=turn["source_platform"],
                ai_reply_text=turn["ai_reply_text"],
                correction=turn["correction"] if isinstance(turn["correction"], dict) else (
                    json.loads(turn["correction"]) if turn["correction"] else None
                ),
                has_audio=turn["has_audio"],
                created_at=turn["created_at"],
            )
            for turn in turns
        ]
        return HistoryResponse(turns=formatted_turns, next_cursor=next_cursor)

    @v1.post("/admin/phrase-of-the-day/trigger", response_model=PhraseOfTheDayResponse)
    def trigger_phrase_of_the_day(
        s: AppState = Depends(get_state)
    ) -> PhraseOfTheDayResponse:
        from chatty_rest.core.phrase_service import PhraseService
        service = PhraseService(s.store, s.settings)
        record = service.generate_and_broadcast_daily_phrase()
        if not record:
            from fastapi import HTTPException
            raise HTTPException(status_code=400, detail="Phrase already generated for today")
        return PhraseOfTheDayResponse(**record)

    @v1.get("/admin/phrase-of-the-day/pending-broadcast", response_model=PhraseOfTheDayResponse | None)
    async def get_pending_broadcast(s: AppState = Depends(get_state)) -> PhraseOfTheDayResponse | None:
        record = s.store.get_pending_phrase_broadcast()
        return PhraseOfTheDayResponse(**record) if record else None

    @v1.post("/admin/phrase-of-the-day/{phrase_id}/mark-broadcasted")
    async def mark_phrase_broadcasted(phrase_id: int, s: AppState = Depends(get_state)) -> dict:
        s.store.mark_phrase_broadcasted(phrase_id)
        return {"status": "ok"}

    @v1.get("/users/telegram-ids")
    async def get_all_telegram_ids(s: AppState = Depends(get_state)) -> list[int]:
        return s.store.get_active_telegram_user_ids(days=3)

    @v1.get("/admin/phrase-of-the-day", response_model=PhraseOfTheDayListResponse)
    async def get_phrases_of_the_day(
        s: AppState = Depends(get_state)
    ) -> PhraseOfTheDayListResponse:
        records = s.store.get_all_phrases_of_the_day()
        return PhraseOfTheDayListResponse(phrases=[PhraseOfTheDayResponse(**r) for r in records])

    @v1.post("/telegram/callback-query/phrase-feedback")
    async def handle_phrase_feedback(
        req: PhraseFeedbackRequest,
        s: AppState = Depends(get_state)
    ) -> dict:
        if req.action == "useful":
            s.store.increment_phrase_useful(req.phrase_id)
        elif req.action == "not_useful":
            s.store.increment_phrase_not_useful(req.phrase_id)
        return {"status": "ok"}
    @v1.get("/me/settings", response_model=UserSettings)
    async def web_settings(
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> UserSettings:
        return s.settings_service.get_settings(user_id)

    @v1.patch("/me/settings", response_model=UserSettings)
    async def web_update_settings(
        body: SettingsPatch,
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> UserSettings:
        return await patch_settings(user_id=user_id, body=body, s=s)

    @v1.post("/me/reset-conversation", response_model=UserSettings)
    async def web_reset_conversation(
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> UserSettings:
        return s.settings_service.reset_conversation(user_id)

    @v1.post("/me/messages", response_model=MessageApiResponse)
    async def web_process_message(
        body: ProcessMessageRequest,
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> MessageApiResponse:
        body.source_platform = "web"
        return await process_message(body=body, user_id=user_id, s=s)

    @v1.post("/me/messages/opener", response_model=MessageApiResponse)
    async def web_generate_opener(
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> MessageApiResponse:
        return await generate_opener(user_id=user_id, s=s)

    @v1.post("/me/voice/transcribe", response_model=TranscribeResponse)
    async def web_transcribe_voice(
        file: UploadFile = File(...),
        user_id: int = Depends(require_web_auth),
        s: AppState = Depends(get_state),
    ) -> TranscribeResponse:
        return await transcribe_voice(user_id=user_id, file=file, s=s)

    app.include_router(v1, prefix="/v1")
    return app
