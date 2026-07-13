from __future__ import annotations

import logging
import mimetypes
import time

import httpx

from chatty_rest.config import Settings
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.openai_provider import OpenAISTTProvider

logger = logging.getLogger(__name__)


class RemoteSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        runtime_config: RuntimeConfig | None = None,
    ) -> None:
        if not settings.stt_remote_url:
            raise ValueError("STT_PROVIDER=remote requires STT_REMOTE_URL")
        self._settings = settings
        self._store = store
        self._runtime_config = runtime_config

    @property
    def _remote_url(self) -> str:
        return self._settings.stt_remote_url.rstrip("/")

    @property
    def _remote_token(self) -> str:
        return self._settings.stt_remote_token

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
        try:
            return await self._transcribe_remote(
                audio_bytes,
                filename=filename,
                content_type=content_type,
                language=language,
                user_id=user_id,
                previous_assistant_message=previous_assistant_message,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
            )
        except STTProviderError as exc:
            if not exc.retryable or not self._fallback_enabled():
                raise
            logger.warning("Remote STT failed (%s); falling back to OpenAI", exc)
            return await self._fallback_provider().transcribe(
                audio_bytes,
                filename=filename,
                content_type=content_type,
                language=language,
                user_id=user_id,
                previous_assistant_message=previous_assistant_message,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
            )

    def _fallback_enabled(self) -> bool:
        return (
            self._settings.stt_fallback_provider == "openai"
            and bool(self._settings.openai_api_key)
        )

    def _fallback_provider(self) -> OpenAISTTProvider:
        return OpenAISTTProvider(self._settings, self._store, self._runtime_config)

    async def _transcribe_remote(
        self,
        audio_bytes: bytes,
        *,
        filename: str | None,
        content_type: str | None,
        language: str,
        user_id: int | None,
        previous_assistant_message: str | None,
        request_id: str | None,
        practice_turn_id: int | None,
    ) -> TranscriptionResult:
        started = time.perf_counter()
        upload_filename = filename or "audio.ogg"
        upload_content_type = content_type or mimetypes.guess_type(upload_filename)[0] or "application/octet-stream"
        headers: dict[str, str] = {}
        if self._remote_token:
            headers["Authorization"] = f"Bearer {self._remote_token}"
        data = {"language": language}
        if previous_assistant_message:
            data["previous_assistant_message"] = previous_assistant_message
        try:
            timeout = (
                self._runtime_config.stt_timeout_seconds
                if self._runtime_config is not None
                else self._settings.stt_timeout_seconds
            )
            async with httpx.AsyncClient(timeout=timeout) as client:
                response = await client.post(
                    f"{self._remote_url}/transcribe",
                    headers=headers,
                    data=data,
                    files={"audio": (upload_filename, audio_bytes, upload_content_type)},
                )
                response.raise_for_status()
                payload = response.json()
        except httpx.HTTPStatusError as exc:
            retryable = exc.response.status_code in {408, 429, 500, 502, 503, 504}
            raise STTProviderError(
                f"Remote STT HTTP {exc.response.status_code}",
                retryable=retryable,
            ) from exc
        except httpx.RequestError as exc:
            raise STTProviderError("Remote STT request failed.", retryable=True) from exc
        except Exception as exc:  # noqa: BLE001
            raise STTProviderError("Remote STT response invalid.", retryable=False) from exc

        text = str(payload.get("text", "")).strip()
        model = str(payload.get("model", "remote"))
        latency_ms = int(payload.get("latency_ms", (time.perf_counter() - started) * 1000))
        if not text:
            raise STTProviderError("Remote STT returned empty transcript.", retryable=True)
        self._store.log_stt(
            user_id=user_id,
            model=model,
            audio_size=len(audio_bytes),
            latency_ms=latency_ms,
            request_id=request_id,
            practice_turn_id=practice_turn_id,
        )
        return TranscriptionResult(text=text, model=model, latency_ms=latency_ms)
