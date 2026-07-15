from __future__ import annotations

import asyncio
import logging
import time

from google import genai
from google.genai import types

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMMessage, LLMProviderError, LLMResponse
from chatty_rest.llm.model_selection import gemini_model_for_pass
from chatty_rest.llm.retry import is_transient_llm_error

logger = logging.getLogger(__name__)


class GeminiProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._client = genai.Client(api_key=settings.gemini_api_key)
        self._settings = settings
        self._runtime_config = runtime_config
        self._store = store

    @property
    def _model(self) -> str:
        return gemini_model_for_pass(self._settings, self._runtime_config, None)

    def _model_for(self, pass_type: str | None) -> str:
        return gemini_model_for_pass(self._settings, self._runtime_config, pass_type)

    def _log(
        self,
        *,
        user_id: int | None,
        pass_type: str | None,
        model: str,
        latency_ms: int,
        messages: list[LLMMessage],
        output: str,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> None:
        preview_in = messages[-1].content[:500] if messages else ""
        preview_out = output[:500]
        self._store.log_llm(
            user_id=user_id,
            pass_type=pass_type,
            model=model,
            latency_ms=latency_ms,
            input_preview=preview_in,
            output_preview=preview_out,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )

    def _contents(self, messages: list[LLMMessage]) -> str:
        if not messages:
            return ""
        return messages[-1].content

    def _call(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool,
        user_id: int | None,
        pass_type: str | None,
        request_id: str | None,
        practice_turn_id: int | None,
        timeout: float | None = None,
    ) -> LLMResponse:
        started = time.perf_counter()
        model = self._model_for(pass_type)
        config_kwargs: dict = {"temperature": temperature}
        if json_mode:
            config_kwargs["response_mime_type"] = "application/json"
        if timeout is not None:
            config_kwargs["http_options"] = types.HttpOptions(timeout=max(1, int(timeout)))
        try:
            response = self._client.models.generate_content(
                model=model,
                contents=self._contents(messages),
                config=types.GenerateContentConfig(**config_kwargs),
            )
            content = (response.text or "").strip()
        except Exception as exc:  # noqa: BLE001
            is_transient = is_transient_llm_error(exc)
            if is_transient:
                logger.warning(f"Gemini API error (transient): {exc}")
            else:
                logger.exception("Gemini API error")
            raise LLMProviderError(
                "Language model request failed.",
                retryable=is_transient,
            ) from exc
        latency_ms = int((time.perf_counter() - started) * 1000)
        self._log(
            user_id=user_id,
            pass_type=pass_type,
            model=model,
            latency_ms=latency_ms,
            messages=messages,
            output=content,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return LLMResponse(content=content, model=model, latency_ms=latency_ms)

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
        timeout = (
            self._runtime_config.llm_timeout_seconds
            if self._runtime_config is not None
            else self._settings.llm_timeout_seconds
        )
        if request_context is not None:
            rem = request_context.remaining_ms()
            if rem is not None:
                timeout = min(timeout, max(1.0, rem / 1000.0))
        try:
            return await asyncio.wait_for(
                asyncio.to_thread(
                    self.complete_sync,
                    messages,
                    temperature=temperature,
                    json_mode=json_mode,
                    user_id=user_id,
                    pass_type=pass_type,
                    request_id=request_id,
                    practice_turn_id=practice_turn_id,
                    timeout=timeout,
                ),
                timeout=timeout,
            )
        except TimeoutError as exc:
            raise LLMProviderError("Language model request timed out.", retryable=True) from exc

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
        return self._call(
            messages,
            temperature=temperature,
            json_mode=json_mode,
            user_id=user_id,
            pass_type=pass_type,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
            timeout=timeout,
        )
