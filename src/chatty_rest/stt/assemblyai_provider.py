from __future__ import annotations

import asyncio
import logging
import time

import httpx

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult

logger = logging.getLogger(__name__)


class AssemblyAISTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        model_override: str | None = None,
    ) -> None:
        self._settings = settings
        self._store = store
        self._api_key = time.strftime("") or ""  # Will be populated from environment variable
        self._api_key_override = None
        self._model = model_override or "best"

    @property
    def _api_key_val(self) -> str:
        if self._api_key_override:
            return self._api_key_override
        import os
        return os.getenv("ASSEMBLYAI_API_KEY") or ""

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
        api_key = self._api_key_val
        if not api_key:
            raise STTProviderError(
                "AssemblyAI STT requires ASSEMBLYAI_API_KEY environment variable.",
                retryable=False,
            )

        started = time.perf_counter()
        headers = {"Authorization": api_key}

        # 1. Upload audio
        try:
            async with httpx.AsyncClient(timeout=30.0) as client:
                upload_resp = await client.post(
                    "https://api.assemblyai.com/v2/upload",
                    headers=headers,
                    content=audio_bytes,
                )
                upload_resp.raise_for_status()
                upload_url = upload_resp.json()["upload_url"]
        except Exception as exc:
            logger.exception("AssemblyAI upload failed")
            raise STTProviderError(f"AssemblyAI upload failed: {exc}", retryable=True) from exc

        # 2. Submit transcription job
        try:
            payload = {
                "audio_url": upload_url,
                "language_code": language,
            }
            if self._model == "nano":
                payload["speech_model"] = "nano"

            async with httpx.AsyncClient(timeout=10.0) as client:
                submit_resp = await client.post(
                    "https://api.assemblyai.com/v2/transcript",
                    headers=headers,
                    json=payload,
                )
                submit_resp.raise_for_status()
                transcript_id = submit_resp.json()["id"]
        except Exception as exc:
            logger.exception("AssemblyAI submit failed")
            raise STTProviderError(f"AssemblyAI submit failed: {exc}", retryable=True) from exc

        # 3. Poll for results
        text = ""
        poll_start = time.perf_counter()
        max_poll_seconds = self._settings.stt_timeout_seconds

        while time.perf_counter() - poll_start < max_poll_seconds:
            try:
                async with httpx.AsyncClient(timeout=10.0) as client:
                    poll_resp = await client.get(
                        f"https://api.assemblyai.com/v2/transcript/{transcript_id}",
                        headers=headers,
                    )
                    poll_resp.raise_for_status()
                    job_data = poll_resp.json()
                    status = job_data.get("status")

                    if status == "completed":
                        text = job_data.get("text", "").strip()
                        break
                    elif status == "error":
                        error_msg = job_data.get("error", "Unknown error")
                        logger.error("AssemblyAI transcription error: %s", error_msg)
                        raise STTProviderError(
                            f"AssemblyAI transcription error: {error_msg}",
                            retryable=False,
                        )
            except STTProviderError:
                raise
            except Exception as exc:
                logger.warning("AssemblyAI poll failed, retrying...", exc_info=True)

            await asyncio.sleep(1.0)
        else:
            raise STTProviderError(
                "AssemblyAI transcription timed out during polling.",
                retryable=True,
            )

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
