from __future__ import annotations

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMMessage, LLMResponse
from chatty_rest.llm.fallback_provider import FallbackLLMProvider
from chatty_rest.llm.single_provider import create_single_provider


from typing import TYPE_CHECKING
if TYPE_CHECKING:
    from chatty_rest.core.request_context import RequestContext


class RuntimeLLMProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig,
    ) -> None:
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config
        self._impl: FallbackLLMProvider | None = None
        self._impl_key: str | None = None
        self._admin_notifier = None

    def _delegate(self) -> FallbackLLMProvider:
        primary = self._runtime_config.llm_provider
        if primary not in {"openai", "gemini"}:
            raise ValueError(f"Unsupported LLM provider: {primary}")
        if primary != self._impl_key or self._impl is None:
            fallback = "openai" if primary == "gemini" else "gemini"
            self._impl = FallbackLLMProvider(
                create_single_provider(primary, self._settings, self._store, self._runtime_config),
                create_single_provider(fallback, self._settings, self._store, self._runtime_config),
                primary_name=primary,
                fallback_name=fallback,
                store=self._store,
                settings=self._settings,
                runtime_config=self._runtime_config,
            )
            if self._admin_notifier is not None:
                self._impl.set_admin_notifier(self._admin_notifier)
            self._impl_key = primary
        return self._impl

    def set_admin_notifier(self, notifier) -> None:
        self._admin_notifier = notifier
        if self._impl is not None:
            self._impl.set_admin_notifier(notifier)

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
        return await self._delegate().complete(
            messages,
            temperature=temperature,
            json_mode=json_mode,
            user_id=user_id,
            pass_type=pass_type,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            request_context=request_context,
        )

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
        timeout: float | None = None,
    ) -> LLMResponse:
        return self._delegate().complete_sync(
            messages,
            temperature=temperature,
            json_mode=json_mode,
            user_id=user_id,
            pass_type=pass_type,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            timeout=timeout,
        )
