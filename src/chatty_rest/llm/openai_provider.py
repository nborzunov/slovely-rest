from __future__ import annotations

import asyncio
import json
import logging
import time

from openai import OpenAI

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.llm.base import LLMMessage, LLMProviderError, LLMResponse
from chatty_rest.llm.model_selection import openai_model_for_pass
from chatty_rest.llm.retry import is_transient_llm_error

logger = logging.getLogger(__name__)


class OpenAIProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        self._client = OpenAI(api_key=settings.openai_api_key)
        self._settings = settings
        self._runtime_config = runtime_config
        self._store = store

    @property
    def _model(self) -> str:
        return openai_model_for_pass(self._settings, self._runtime_config, None)

    def _model_for(self, pass_type: str | None) -> str:
        return openai_model_for_pass(self._settings, self._runtime_config, pass_type)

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
        try:
            kwargs: dict = {
                "model": model,
                "messages": [{"role": m.role, "content": m.content} for m in messages],
                "temperature": temperature,
            }
            if json_mode:
                kwargs["response_format"] = {"type": "json_object"}
            if timeout is not None:
                kwargs["timeout"] = timeout
            response = self._client.chat.completions.create(**kwargs)
            content = response.choices[0].message.content or ""
        except Exception as exc:  # noqa: BLE001
            logger.exception("OpenAI API error")
            raise LLMProviderError(
                "Language model request failed.",
                retryable=is_transient_llm_error(exc),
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


def dumps_for_log(data: dict) -> str:
    return json.dumps(data, ensure_ascii=False)[:500]
