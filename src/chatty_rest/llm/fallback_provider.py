from __future__ import annotations

import asyncio
import logging
import traceback
from collections.abc import Awaitable, Callable
from datetime import datetime, timezone
from typing import Any, TYPE_CHECKING
if TYPE_CHECKING:
    from chatty_rest.core.request_context import RequestContext
    from chatty_rest.core.runtime_config import RuntimeConfig

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMMessage, LLMProvider, LLMProviderError, LLMResponse

logger = logging.getLogger(__name__)

_RETRY_DELAYS_SECONDS = (1.0, 2.0)
AdminNotifier = Callable[..., Awaitable[None]]


class FallbackLLMProvider:
    def __init__(
        self,
        primary: LLMProvider,
        fallback: LLMProvider,
        *,
        primary_name: str,
        fallback_name: str,
        store: Store,
        settings: Settings,
        runtime_config: RuntimeConfig | None = None,
        max_primary_retries: int = 2,
    ) -> None:
        self._primary = primary
        self._fallback = fallback
        self._primary_name = primary_name
        self._fallback_name = fallback_name
        self._store = store
        self._settings = settings
        self._runtime_config = runtime_config
        self._max_primary_retries = max_primary_retries
        self._admin_notifier: AdminNotifier | None = None

    def set_admin_notifier(self, notifier: AdminNotifier | None) -> None:
        self._admin_notifier = notifier

    def _log_error(
        self,
        *,
        user_id: int | None,
        step: str | None,
        provider: str,
        exc: BaseException,
        traceback_text: str,
        details: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        self._store.log_integration_error(
            user_id=user_id,
            step=step or "llm",
            provider=provider,
            error_type=type(exc).__name__,
            error_message=str(exc),
            traceback_text=traceback_text,
            details=details,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )

    async def _notify_fallback(
        self,
        *,
        user_id: int | None,
        pass_type: str | None,
        primary_exc: BaseException,
        attempts: int,
    ) -> None:
        if self._admin_notifier is None:
            return
        await self._admin_notifier(
            user_id=user_id,
            step=pass_type or "llm",
            primary_provider=self._primary_name,
            fallback_provider=self._fallback_name,
            attempts=attempts,
            exc=primary_exc,
        )

    async def complete(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool = False,
        user_id: int | None = None,
        pass_type: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> LLMResponse:
        last_exc: BaseException | None = None
        attempts = 0
        for attempt in range(self._max_primary_retries + 1):
            attempts = attempt + 1
            try:
                return await self._primary.complete(
                    messages,
                    temperature=temperature,
                    json_mode=json_mode,
                    user_id=user_id,
                    pass_type=pass_type,
                    request_id=request_id,
                    practice_turn_id=practice_turn_id,
                    request_context=request_context,
                )
            except LLMProviderError as exc:
                last_exc = exc
                if not exc.retryable or attempt >= self._max_primary_retries:
                    break
                await asyncio.sleep(_RETRY_DELAYS_SECONDS[attempt])

        assert last_exc is not None
        tb = traceback.format_exc()
        self._log_error(
            user_id=user_id,
            step=pass_type,
            provider=self._primary_name,
            exc=last_exc,
            traceback_text=tb,
            details=f"primary_failed_after={attempts}_attempts",
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )

        if request_context is not None:
            remaining = request_context.remaining_ms()
            min_fallback = (
                self._runtime_config.practice_turn_min_fallback_budget_ms
                if self._runtime_config is not None
                else self._settings.practice_turn_min_fallback_budget_ms
            )
            if remaining is not None and remaining < min_fallback:
                logger.warning(
                    "Skipping fallback provider work: remaining budget %sms is below minimum fallback threshold %sms",
                    remaining,
                    min_fallback,
                )
                raise LLMProviderError(
                    "Remaining budget is too low to run fallback provider.",
                    retryable=False,
                ) from last_exc

        try:
            response = await self._fallback.complete(
                messages,
                temperature=temperature,
                json_mode=json_mode,
                user_id=user_id,
                pass_type=pass_type,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                request_context=request_context,
            )
        except LLMProviderError as fallback_exc:
            self._log_error(
                user_id=user_id,
                step=pass_type,
                provider=self._fallback_name,
                exc=fallback_exc,
                traceback_text=traceback.format_exc(),
                details=f"fallback_after_{self._primary_name}",
                request_id=request_id,
                practice_turn_id=practice_turn_id,
            )
            raise fallback_exc from last_exc

        try:
            self._store.insert_analytics_event(
                event_name="provider.fallback",
                occurred_at=datetime.now(timezone.utc),
                source_service="chatty-rest",
                user_id=user_id,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
                metadata={
                    "step": pass_type or "llm",
                    "primary_provider": self._primary_name,
                    "fallback_provider": self._fallback_name,
                    "attempts": attempts,
                },
            )
        except Exception:  # noqa: BLE001
            logger.exception("Provider fallback analytics event tracking failed")
        await self._notify_fallback(
            user_id=user_id,
            pass_type=pass_type,
            primary_exc=last_exc,
            attempts=attempts,
        )
        logger.warning(
            "LLM fallback used user_id=%s pass_type=%s primary=%s fallback=%s model=%s",
            user_id,
            pass_type,
            self._primary_name,
            self._fallback_name,
            response.model,
        )
        return response

    def complete_sync(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool = False,
        user_id: int | None = None,
        pass_type: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> LLMResponse:
        return asyncio.run(
            self.complete(
                messages,
                temperature=temperature,
                json_mode=json_mode,
                user_id=user_id,
                pass_type=pass_type,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
            )
        )
