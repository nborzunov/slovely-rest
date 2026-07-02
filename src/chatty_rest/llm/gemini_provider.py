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
    ) -> LLMResponse:
        started = time.perf_counter()
        model = self._model_for(pass_type)
        config_kwargs: dict = {"temperature": temperature}
        if json_mode:
            config_kwargs["response_mime_type"] = "application/json"
        try:
            response = self._client.models.generate_content(
                model=model,
                contents=self._contents(messages),
                config=types.GenerateContentConfig(**config_kwargs),
            )
            content = (response.text or "").strip()
        except Exception as exc:  # noqa: BLE001
            logger.exception("Gemini API error")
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
    ) -> LLMResponse:
        return await asyncio.to_thread(
            self.complete_sync,
            messages,
            temperature=temperature,
            json_mode=json_mode,
            user_id=user_id,
            pass_type=pass_type,
        )

    def complete_sync(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool = False,
        user_id: int | None = None,
        pass_type: str | None = None,
    ) -> LLMResponse:
        return self._call(
            messages,
            temperature=temperature,
            json_mode=json_mode,
            user_id=user_id,
            pass_type=pass_type,
        )
