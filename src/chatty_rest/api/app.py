from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, FastAPI, File, HTTPException, Query, UploadFile

from chatty_rest.api.auth import require_api_token
from chatty_rest.api.deps import AppState, get_state
from chatty_rest.api.schemas import (
    AccessResponse,
    BanRequest,
    BotMetaResponse,
    ConfigPut,
    DashboardResponse,
    IntegrationErrorsResponse,
    MessageApiResponse,
    ProcessMessageRequest,
    RuntimeConfigResponse,
    SettingsPatch,
    SttReportCreate,
    SttReportsResponse,
    TranscribeResponse,
    UpsertUserRequest,
    UserDetailResponse,
    UserListResponse,
    VoiceTranscriptionPut,
)
from chatty_rest.constants import PENDING_AWAITING_CUSTOM_TOPIC
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.models import UsageEventType, UserSettings
from chatty_rest.stt.base import STTProviderError

logger = logging.getLogger(__name__)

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
        stt_local_model=rc.stt_local_model,
        stt_prompt=rc.stt_prompt,
        tts_provider=rc.tts_provider,
        tts_model=rc.tts_model,
        tts_voice=rc.tts_voice,
        admin_telegram_ids=",".join(str(i) for i in sorted(rc.admin_telegram_ids)),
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

    app = FastAPI(title="Chatty REST API", version="0.4.0", lifespan=lifespan)
    app.state.chatty = state

    @app.get("/health")
    async def health() -> dict[str, str]:
        try:
            with state.store._connect() as conn:  # noqa: SLF001
                conn.execute("SELECT 1")
            return {"status": "ok", "database": "ok"}
        except Exception as exc:  # noqa: BLE001
            logger.exception("Health check failed")
            return {"status": "degraded", "database": str(exc)}

    v1 = APIRouter(dependencies=[Depends(require_api_token)])

    @v1.get("/bot/meta", response_model=BotMetaResponse)
    async def bot_meta(s: AppState = Depends(get_state)) -> BotMetaResponse:
        ids = sorted(s.runtime_config.admin_telegram_ids)
        return BotMetaResponse(admin_telegram_ids=list(ids))

    @v1.post("/users/{user_id}/upsert")
    async def upsert_user(
        user_id: int,
        body: UpsertUserRequest,
        s: AppState = Depends(get_state),
    ):
        return s.store.upsert_user(
            user_id, username=body.username, first_name=body.first_name
        )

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
            return _apply_settings_patch(s, user_id, body)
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
        user = s.store.get_user(user_id)
        if user is None:
            raise HTTPException(status_code=404, detail="User not found")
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
            )
        except Exception as exc:
            logger.exception("Message pipeline failed for user %s", user_id)
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        if body.record_usage:
            event: UsageEventType = (
                "voice_message" if body.input_source == "voice" else "message"
            )
            s.access_control.record_billable_usage(user_id, event)
        return MessageApiResponse.from_message_response(response)

    @v1.post("/messages/opener", response_model=MessageApiResponse)
    async def generate_opener(
        user_id: int = Query(...),
        s: AppState = Depends(get_state),
    ) -> MessageApiResponse:
        settings = s.settings_service.get_settings(user_id)
        try:
            response = await s.message_service.generate_opener(user_id, settings)
        except Exception as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        return MessageApiResponse.from_message_response(response)

    @v1.post("/voice/transcribe", response_model=TranscribeResponse)
    async def transcribe_voice(
        user_id: int = Query(...),
        chat_id: int | None = Query(None),
        message_id: int | None = Query(None),
        voice_file_id: str | None = Query(None),
        file: UploadFile = File(...),
        s: AppState = Depends(get_state),
    ) -> TranscribeResponse:
        audio_bytes = await file.read()
        previous = s.store.get_last_assistant_message(user_id)
        try:
            result = await s.stt_provider.transcribe(
                audio_bytes,
                language="sl",
                user_id=user_id,
                previous_assistant_message=previous,
            )
        except STTProviderError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc
        if chat_id is not None and message_id is not None and voice_file_id:
            s.store.put_voice_transcript_meta(
                chat_id=chat_id,
                message_id=message_id,
                user_id=user_id,
                transcript_text=result.text,
                voice_file_id=voice_file_id,
            )
        return TranscribeResponse(
            text=result.text,
            latency_ms=result.latency_ms,
            chat_id=chat_id,
            message_id=message_id,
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
            bot_private=s.runtime_config.bot_private,
        )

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
        return UserDetailResponse(
            user=user,
            settings=s.store.get_or_create_settings(user_id),
            total_messages=s.store.count_user_messages(user_id),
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
            s.store.set_config(key, value)
        s.runtime_config.invalidate()
        return s.store.get_all_config()

    @v1.get("/admin/runtime", response_model=RuntimeConfigResponse)
    async def admin_runtime(s: AppState = Depends(get_state)) -> RuntimeConfigResponse:
        return _runtime_snapshot(s.runtime_config)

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
        )

    app.include_router(v1, prefix="/v1")
    return app
