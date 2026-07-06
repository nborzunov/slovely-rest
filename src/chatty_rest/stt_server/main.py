from __future__ import annotations

import logging
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, File, Form, Header, HTTPException, UploadFile
from pydantic import BaseModel

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError
from chatty_rest.stt.local_whisper_provider import LocalWhisperSTTProvider

logger = logging.getLogger(__name__)


class TranscribeResponse(BaseModel):
    text: str
    model: str
    latency_ms: int


class HealthResponse(BaseModel):
    status: str
    model: str
    model_loaded: bool


def _require_stt_token(settings: Settings, authorization: str | None) -> None:
    expected = settings.stt_remote_token
    if not expected:
        return
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing bearer token")
    token = authorization.removeprefix("Bearer ").strip()
    if token != expected:
        raise HTTPException(status_code=403, detail="Invalid bearer token")


def create_stt_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    if not settings.stt_local_enabled:
        raise ValueError(
            "STT server requires STT_LOCAL_ENABLED=true and image built with [stt-local]"
        )
    store = Store(
        settings.database_url,
        pool_min_size=1,
        pool_max_size=2,
    )
    provider = LocalWhisperSTTProvider(settings, store)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        logger.info("STT server ready (model=%s)", settings.stt_local_model)
        yield
        store.close()

    app = FastAPI(title="Chatty STT", version="0.4.0", lifespan=lifespan)

    @app.get("/health", response_model=HealthResponse)
    async def health() -> HealthResponse:
        loaded = False
        try:
            provider._get_pipeline()
            loaded = True
        except Exception:  # noqa: BLE001
            loaded = False
        return HealthResponse(
            status="ok" if loaded else "degraded",
            model=settings.stt_local_model,
            model_loaded=loaded,
        )

    @app.post("/transcribe", response_model=TranscribeResponse)
    async def transcribe(
        audio: UploadFile = File(...),
        language: str = Form("sl"),
        previous_assistant_message: str = Form(""),
        authorization: str | None = Header(default=None),
    ) -> TranscribeResponse:
        _require_stt_token(settings, authorization)
        body = await audio.read()
        if not body:
            raise HTTPException(status_code=400, detail="Empty audio")
        try:
            result = await provider.transcribe(
                body,
                language=language,
                previous_assistant_message=previous_assistant_message or None,
            )
        except STTProviderError as exc:
            status = 503 if exc.retryable else 400
            raise HTTPException(status_code=status, detail=str(exc)) from exc
        return TranscribeResponse(
            text=result.text,
            model=result.model,
            latency_ms=result.latency_ms,
        )

    return app


def main() -> None:
    import uvicorn

    logging.basicConfig(
        format="%(asctime)s - %(name)s - %(levelname)s - %(message)s",
        level=logging.INFO,
    )
    settings = Settings.from_env()
    port = int(os.getenv("STT_PORT", "8090"))
    app = create_stt_app(settings)
    uvicorn.run(app, host="0.0.0.0", port=port, log_level="info")
