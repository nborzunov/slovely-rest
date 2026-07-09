from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
import traceback

from chatty_rest.constants import InputSource, voice_speed_value
from chatty_rest.config import Settings
from chatty_rest.core.request_context import RequestContext
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMProvider, LLMProviderError
from chatty_rest.models import (
    CorrectionResult,
    IntegrationErrorDetail,
    MessageResponse,
    PipelineTimings,
    UserSettings,
    effective_explanation_lang,
    effective_topic_description,
)
from chatty_rest.pipeline.conversation import ConversationPass
from chatty_rest.pipeline.correction import (
    CorrectionPass,
    cap_displayed_mistakes,
    filter_mistakes_by_mode,
    filter_punctuation_mistakes,
)
from chatty_rest.tts.base import TTSProvider, TTSProviderError

logger = logging.getLogger(__name__)

CorrectionReadyCallback = Callable[[CorrectionResult], Awaitable[None]]


class MessageService:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        provider: LLMProvider,
        tts_provider: TTSProvider | None = None,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config
        self._correction = CorrectionPass(provider, settings, runtime_config)
        self._conversation = ConversationPass(provider, settings, runtime_config)
        self._tts_provider = tts_provider

    def _log_pipeline_timings(
        self,
        user_id: int,
        timings: PipelineTimings,
        *,
        input_source: InputSource,
        request_context: RequestContext | None = None,
    ) -> None:
        logger.info(
            "pipeline timings user_id=%s request_id=%s practice_turn_id=%s "
            "input_source=%s stt_ms=%s correction_ms=%s conversation_ms=%s "
            "tts_ms=%s total_ms=%s",
            user_id,
            request_context.request_id if request_context else "",
            request_context.practice_turn_id if request_context else "",
            input_source,
            timings.stt_ms,
            timings.correction_ms,
            timings.conversation_ms,
            timings.tts_ms,
            timings.total_ms,
        )

    async def handle_user_message(
        self,
        user_id: int,
        text: str,
        user_settings: UserSettings,
        correction_mode: str,
        input_source: InputSource = "text",
        *,
        stt_ms: int | None = None,
        on_correction_ready: CorrectionReadyCallback | None = None,
        request_context: RequestContext | None = None,
    ) -> MessageResponse:
        if self._runtime_config is not None:
            self._store.set_history_limit(self._runtime_config.history_limit)
        history = self._store.get_history(user_id)
        previous_assistant_message = self._store.get_last_assistant_message(user_id)
        timings = PipelineTimings(stt_ms=stt_ms)
        if user_settings.pronouns is None:
            raise ValueError("pronouns_not_set")

        async def run_correction() -> tuple[CorrectionResult | None, int]:
            started = time.perf_counter()
            correction = await self._correction.run_async(
                user_message=text,
                level=user_settings.level,
                corrections_mode=correction_mode,
                explanation_lang=effective_explanation_lang(user_settings),
                pronouns=user_settings.pronouns,
                previous_assistant_message=previous_assistant_message,
                user_id=user_id,
                input_source=input_source,
                request_context=request_context,
            )
            correction = filter_punctuation_mistakes(correction)
            filtered = filter_mistakes_by_mode(correction, correction_mode)
            filtered = cap_displayed_mistakes(filtered)
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            return (filtered if filtered.mistakes else None), elapsed_ms

        async def run_conversation() -> tuple[str, int]:
            started = time.perf_counter()
            reply = await self._conversation.run_async(
                user_message=text,
                level=user_settings.level,
                topic=user_settings.topic,
                pronouns=user_settings.pronouns,
                history=history,
                topic_description=effective_topic_description(user_settings),
                user_id=user_id,
                request_context=request_context,
            )
            elapsed_ms = int((time.perf_counter() - started) * 1000)
            return reply, elapsed_ms

        reply: str | None = None
        filtered: CorrectionResult | None = None
        tts_task: asyncio.Task[None] | None = None
        response = MessageResponse(timings=timings)

        async def finish_conversation() -> None:
            nonlocal reply, tts_task
            reply, timings.conversation_ms = await run_conversation()
            if user_settings.reply_mode == "voice" and self._tts_provider is not None:
                tts_task = asyncio.create_task(
                    self._synthesize_reply(
                        user_id,
                        user_settings,
                        reply,
                        response,
                        request_context=request_context,
                    )
                )

        async def finish_correction() -> None:
            nonlocal filtered
            filtered, timings.correction_ms = await run_correction()
            if filtered is not None and on_correction_ready is not None:
                await on_correction_ready(filtered)

        async with asyncio.TaskGroup() as tg:
            tg.create_task(finish_conversation())
            tg.create_task(finish_correction())

        assert reply is not None
        self._store.append_history(user_id, "user", text)
        self._store.append_history(user_id, "assistant", reply)
        response.reply = reply
        if filtered is not None:
            response.correction = filtered
        if tts_task is not None:
            await tts_task

        self._log_pipeline_timings(
            user_id,
            timings,
            input_source=input_source,
            request_context=request_context,
        )
        return response

    async def _synthesize_reply(
        self,
        user_id: int,
        user_settings: UserSettings,
        reply: str,
        response: MessageResponse,
        *,
        request_context: RequestContext | None = None,
    ) -> None:
        if self._tts_provider is None:
            return
        if request_context is not None:
            remaining = request_context.remaining_ms()
            min_tts = (
                self._runtime_config.practice_turn_min_tts_budget_ms
                if self._runtime_config is not None
                else self._settings.practice_turn_min_tts_budget_ms
            )
            if remaining is not None and remaining < min_tts:
                logger.warning(
                    "Skipping voice synthesis (TTS) because remaining budget %sms is below min TTS threshold %sms",
                    remaining,
                    min_tts,
                )
                response.voice_degraded = True
                response.timings.tts_ms = 0
                return
        started = time.perf_counter()
        try:
            synthesis = await self._tts_provider.synthesize(
                reply,
                user_id=user_id,
                speed=voice_speed_value(user_settings.voice_speed),
                request_id=request_context.request_id if request_context else None,
                practice_turn_id=request_context.practice_turn_id
                if request_context
                else None,
                request_context=request_context,
            )
            response.reply_audio = synthesis.audio
        except TTSProviderError as exc:
            response.tts_failed = True
            response.integration_errors.append(
                IntegrationErrorDetail(
                    step="tts",
                    error=str(exc),
                    traceback=traceback.format_exc(),
                )
            )
        finally:
            response.timings.tts_ms = int((time.perf_counter() - started) * 1000)

    async def generate_opener(
        self,
        user_id: int,
        user_settings: UserSettings,
        *,
        request_context: RequestContext | None = None,
    ) -> MessageResponse:
        if user_settings.pronouns is None:
            raise ValueError("pronouns_not_set")
        timings = PipelineTimings()

        started = time.perf_counter()
        opener = await self._conversation.opener_async(
            level=user_settings.level,
            topic=user_settings.topic,
            pronouns=user_settings.pronouns,
            topic_description=effective_topic_description(user_settings),
            user_id=user_id,
            request_context=request_context,
        )
        timings.conversation_ms = int((time.perf_counter() - started) * 1000)

        self._store.append_history(user_id, "assistant", opener)
        response = MessageResponse(reply=opener, timings=timings)
        if user_settings.reply_mode == "voice" and self._tts_provider is not None:
            await self._synthesize_reply(
                user_id,
                user_settings,
                opener,
                response,
                request_context=request_context,
            )

        self._log_pipeline_timings(
            user_id,
            timings,
            input_source="text",
            request_context=request_context,
        )
        return response

    async def handle_user_message_safe(
        self,
        user_id: int,
        text: str,
        user_settings: UserSettings,
        correction_mode: str,
        input_source: InputSource = "text",
        *,
        request_context: RequestContext | None = None,
    ) -> MessageResponse:
        try:
            return await self.handle_user_message(
                user_id,
                text,
                user_settings,
                correction_mode,
                input_source,
                request_context=request_context,
            )
        except LLMProviderError:
            raise
