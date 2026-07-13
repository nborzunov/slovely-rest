from __future__ import annotations

import asyncio
import logging
import time
from dataclasses import dataclass
import json

from google import genai
from google.genai import types

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.media import resolve_audio_upload_metadata
from chatty_rest.stt.prompt import build_stt_prompt
from chatty_rest.stt.validation import (
    extract_transcript_from_json_response,
    looks_like_explanatory_stt_response,
    normalize_transcript_text,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class GeminiSTTModelSpec:
    requested_model: str
    api_model: str
    config: types.GenerateContentConfig | None = None


def resolve_gemini_stt_model(model_name: str) -> GeminiSTTModelSpec:
    preset_prefix = "gemini-3.1-pro-preview@"
    if not model_name.startswith(preset_prefix):
        return GeminiSTTModelSpec(requested_model=model_name, api_model=model_name)

    preset_name = model_name.removeprefix(preset_prefix)
    thinking_level = {
        "low": types.ThinkingLevel.LOW,
        "mid": types.ThinkingLevel.MEDIUM,
        "high": types.ThinkingLevel.HIGH,
    }.get(preset_name)
    if thinking_level is None:
        return GeminiSTTModelSpec(requested_model=model_name, api_model="gemini-3.1-pro-preview")

    return GeminiSTTModelSpec(
        requested_model=model_name,
        api_model="gemini-3.1-pro-preview",
        config=types.GenerateContentConfig(
            thinkingConfig=types.ThinkingConfig(
                thinkingLevel=thinking_level,
            ),
        ),
    )


class GeminiSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
        model_override: str | None = None,
    ) -> None:
        self._client = genai.Client(api_key=settings.gemini_api_key)
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config
        self._model_override = model_override

    @property
    def _model(self) -> str:
        if self._model_override:
            return self._model_override
        # Check if there is an STT gemini model configured, or fallback to default
        if self._runtime_config is not None:
            return getattr(self._runtime_config, "stt_model", self._settings.stt_model)
        return self._settings.stt_model

    @property
    def _model_spec(self) -> GeminiSTTModelSpec:
        return resolve_gemini_stt_model(self._model)

    @property
    def _prompt(self) -> str:
        if self._runtime_config is not None:
            return self._runtime_config.stt_prompt
        return self._settings.stt_prompt

    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        filename: str | None = None,
        content_type: str | None = None,
        language: str = "sl",
        user_id: int | None = None,
        previous_assistant_message: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> TranscriptionResult:
        started = time.perf_counter()
        base_prompt = build_stt_prompt(self._prompt, previous_assistant_message)
        instructions = (
            f"{base_prompt}\n\n"
            'Return strict JSON only in this form: {"transcript":"..."}.\n'
            "Do not include explanations, translations, markdown, or extra keys."
        )

        try:
            _, mime_type = resolve_audio_upload_metadata(
                filename=filename,
                content_type=content_type,
            )
            model_spec = self._model_spec
            response = await asyncio.to_thread(
                self._client.models.generate_content,
                model=model_spec.api_model,
                contents=[
                    types.Part.from_bytes(data=audio_bytes, mime_type=mime_type),
                    instructions,
                ],
                config=_merge_gemini_config(
                    model_spec.config,
                    types.GenerateContentConfig(
                        responseMimeType="application/json",
                        responseSchema={
                            "type": "object",
                            "properties": {
                                "transcript": {"type": "string"},
                            },
                            "required": ["transcript"],
                        },
                    ),
                ),
            )
            raw_text = (response.text or "").strip()
            text = extract_transcript_from_json_response(raw_text)
            if text is None:
                raise STTProviderError(
                    f"Gemini STT returned non-JSON output: {raw_text[:400]}",
                    retryable=True,
                )
            text = normalize_transcript_text(text)
            if looks_like_explanatory_stt_response(text):
                raise STTProviderError(
                    f"Gemini STT returned explanatory output instead of transcript: {text[:400]}",
                    retryable=True,
                )
        except Exception as exc:
            logger.exception("Gemini STT provider error")
            raise STTProviderError(f"Gemini STT failed: {exc}", retryable=True) from exc

        latency_ms = int((time.perf_counter() - started) * 1000)
        self._store.log_stt(
            user_id=user_id,
            model=self._model,
            audio_size=len(audio_bytes),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return TranscriptionResult(text=text, model=self._model, latency_ms=latency_ms)


def _merge_gemini_config(
    left: types.GenerateContentConfig | None,
    right: types.GenerateContentConfig,
) -> types.GenerateContentConfig:
    if left is None:
        return right

    payload: dict[str, object] = json.loads(left.model_dump_json(by_alias=True, exclude_none=True))
    payload.update(json.loads(right.model_dump_json(by_alias=True, exclude_none=True)))
    return types.GenerateContentConfig.model_validate(payload)
