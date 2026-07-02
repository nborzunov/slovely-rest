from __future__ import annotations

import asyncio
import logging
import traceback
from collections.abc import Awaitable, Callable
from typing import Any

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
        max_primary_retries: int = 2,
    ) -> None:
        self._primary = primary
        self._fallback = fallback
        self._primary_name = primary_name
        self._fallback_name = fallback_name
        self._store = store
        self._settings = settings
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
    ) -> None:
        self._store.log_integration_error(
            user_id=user_id,
            step=step or "llm",
            provider=provider,
            error_type=type(exc).__name__,
            error_message=str(exc),
            traceback_text=traceback_text,
            details=details,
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
        )

        try:
            response = await self._fallback.complete(
                messages,
                temperature=temperature,
                json_mode=json_mode,
                user_id=user_id,
                pass_type=pass_type,
            )
        except LLMProviderError as fallback_exc:
            self._log_error(
                user_id=user_id,
                step=pass_type,
                provider=self._fallback_name,
                exc=fallback_exc,
                traceback_text=traceback.format_exc(),
                details=f"fallback_after_{self._primary_name}",
            )
            raise fallback_exc from last_exc

        self._store.log_integration_error(
            user_id=user_id,
            step="llm_fallback",
            provider=self._fallback_name,
            error_type="FallbackUsed",
            error_message=(
                f"{self._primary_name} failed after {attempts} attempts; "
                f"used {self._fallback_name} for {pass_type or 'llm'}"
            ),
            traceback_text=tb,
            details=f"primary={self._primary_name};pass_type={pass_type}",
        )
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
    ) -> LLMResponse:
        return asyncio.run(
            self.complete(
                messages,
                temperature=temperature,
                json_mode=json_mode,
                user_id=user_id,
                pass_type=pass_type,
            )
        )
