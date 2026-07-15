from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

DEFAULT_STT_PROMPT = (
    "Transcribe spoken Slovenian exactly as heard. "
    "Do not translate. "
    "Do not correct grammar. "
    "Output only the transcription text. "
    "Use normal punctuation when clear from the audio."
)


def _env_float(name: str, default: float) -> float:
    value = os.getenv(name)
    return float(value.strip()) if value is not None else default


def _env_int(name: str, default: int) -> int:
    value = os.getenv(name)
    return int(value.strip()) if value is not None else default


def _env_str(name: str, default: str = "") -> str:
    return os.getenv(name, default).strip()


def _env_bool(name: str, default: bool = False) -> bool:
    value = os.getenv(name)
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() in ("1", "true", "yes", "on")


def _normalize_database_url(url: str) -> str:
    if url.startswith("postgres://"):
        return "postgresql://" + url[len("postgres://") :]
    return url


def _project_root() -> Path:
    return Path(__file__).resolve().parents[2]


def _load_env_file() -> None:
    for env_path in (_project_root() / ".env", Path("/app/.env"), Path.cwd() / ".env"):
        if env_path.is_file():
            load_dotenv(env_path)
            return
    load_dotenv()


def _default_resource_dir(name: str) -> Path:
    env_name = f"{name.upper()}_DIR"
    if env_value := os.getenv(env_name):
        return Path(env_value.strip())
    for candidate in (_project_root() / name, Path("/app") / name, Path.cwd() / name):
        if candidate.is_dir():
            return candidate
    return _project_root() / name


@dataclass(frozen=True)
class Settings:
    openai_api_key: str
    openai_model: str
    openai_correction_model: str
    openai_conversation_model: str
    gemini_api_key: str
    gemini_model: str
    gemini_correction_model: str
    gemini_conversation_model: str
    llm_provider: str
    stt_provider: str
    stt_model: str
    stt_prompt: str
    tts_provider: str
    tts_model: str
    tts_voice: str
    llm_timeout_seconds: float
    stt_timeout_seconds: float
    tts_timeout_seconds: float
    practice_turn_max_budget_ms: int
    practice_turn_min_fallback_budget_ms: int
    practice_turn_min_tts_budget_ms: int
    max_message_chars: int
    max_voice_bytes: int
    max_transcript_chars: int
    max_reply_audio_bytes: int
    database_url: str
    correction_temperature: float
    conversation_temperature: float
    history_limit: int
    prompts_dir: Path
    locales_dir: Path
    rest_api_token: str
    allow_multiple_phrases_per_day: bool
    telegram_rest_api_token: str
    admin_rest_api_token: str
    worker_rest_api_token: str
    admin_telegram_ids: frozenset[int]
    port: int
    database_pool_min_size: int
    database_pool_max_size: int
    redis_url: str
    stt_remote_url: str
    stt_remote_token: str
    stt_fallback_provider: str
    openai_admin_api_key: str
    google_billing_project_id: str
    google_billing_dataset: str
    google_billing_table: str
    google_billing_access_token: str
    google_billing_service_filter: str
    railway_billing_api_token: str
    railway_billing_graphql_query: str
    jwt_secret: str
    jwt_algorithm: str
    allowed_origins: list[str]
    google_client_id: str
    telegram_bot_token: str
    audio_storage_endpoint: str = ""
    audio_storage_region: str = "auto"
    audio_storage_bucket: str = ""
    audio_storage_access_key: str = ""
    audio_storage_secret_key: str = ""
    audio_storage_retention_hours: int = 24

    @classmethod
    def from_env(cls) -> Settings:
        _load_env_file()
        api_key = _env_str("OPENAI_API_KEY")
        database_url = _env_str("DATABASE_URL")
        rest_api_token = _env_str("REST_API_TOKEN")
        if not api_key:
            raise ValueError("OPENAI_API_KEY is required")
        if not database_url:
            raise ValueError("DATABASE_URL is required")
        if not rest_api_token:
            raise ValueError("REST_API_TOKEN is required")

        llm_provider = _env_str("LLM_PROVIDER", "gemini").lower()
        gemini_api_key = _env_str("GEMINI_API_KEY")
        if llm_provider == "gemini" and not gemini_api_key:
            raise ValueError("GEMINI_API_KEY is required when LLM_PROVIDER=gemini")

        raw_admin_ids = _env_str("ADMIN_TELEGRAM_IDS")
        admin_ids = (
            frozenset(int(x.strip()) for x in raw_admin_ids.split(",") if x.strip())
            if raw_admin_ids
            else frozenset()
        )

        openai_model = _env_str("OPENAI_MODEL", "gpt-4o")
        gemini_model = _env_str("GEMINI_MODEL", "gemini-2.5-pro")
        return cls(
            openai_api_key=api_key,
            openai_model=openai_model,
            openai_correction_model=_env_str("OPENAI_CORRECTION_MODEL", openai_model),
            openai_conversation_model=_env_str("OPENAI_CONVERSATION_MODEL", "gpt-4o-mini"),
            gemini_api_key=gemini_api_key,
            gemini_model=gemini_model,
            gemini_correction_model=_env_str("GEMINI_CORRECTION_MODEL", gemini_model),
            gemini_conversation_model=_env_str(
                "GEMINI_CONVERSATION_MODEL", "gemini-2.5-flash"
            ),
            llm_provider=llm_provider,
            stt_provider=_env_str("STT_PROVIDER", "chain").lower(),
            stt_model=_env_str(
                "STT_MODEL",
                "scribe_v2->fallback->gemini-3.1-pro-preview@high",
            ),
            stt_prompt=_env_str("STT_PROMPT", DEFAULT_STT_PROMPT),
            tts_provider=_env_str("TTS_PROVIDER", "openai"),
            tts_model=_env_str("TTS_MODEL", "tts-1"),
            tts_voice=_env_str("TTS_VOICE", "nova"),
            llm_timeout_seconds=_env_float("LLM_TIMEOUT_SECONDS", 45.0),
            stt_timeout_seconds=_env_float("STT_TIMEOUT_SECONDS", 45.0),
            tts_timeout_seconds=_env_float("TTS_TIMEOUT_SECONDS", 30.0),
            practice_turn_max_budget_ms=_env_int("PRACTICE_TURN_MAX_BUDGET_MS", 45_000),
            practice_turn_min_fallback_budget_ms=_env_int(
                "PRACTICE_TURN_MIN_FALLBACK_BUDGET_MS", 2_500
            ),
            practice_turn_min_tts_budget_ms=_env_int(
                "PRACTICE_TURN_MIN_TTS_BUDGET_MS", 2_500
            ),
            max_message_chars=_env_int("MAX_MESSAGE_CHARS", 4000),
            max_voice_bytes=_env_int("MAX_VOICE_BYTES", 20_000_000),
            max_transcript_chars=_env_int("MAX_TRANSCRIPT_CHARS", 4000),
            max_reply_audio_bytes=_env_int("MAX_REPLY_AUDIO_BYTES", 4_000_000),
            database_url=_normalize_database_url(database_url),
            correction_temperature=_env_float("CORRECTION_TEMPERATURE", 0.2),
            conversation_temperature=_env_float("CONVERSATION_TEMPERATURE", 0.5),
            history_limit=_env_int("HISTORY_LIMIT", 20),
            prompts_dir=_default_resource_dir("prompts"),
            locales_dir=_default_resource_dir("locales"),
            rest_api_token=rest_api_token,
            telegram_rest_api_token=_env_str("TELEGRAM_REST_API_TOKEN"),
            admin_rest_api_token=_env_str("ADMIN_REST_API_TOKEN"),
            worker_rest_api_token=_env_str("WORKER_REST_API_TOKEN"),
            admin_telegram_ids=admin_ids,
            port=_env_int("PORT", 8080),
            database_pool_min_size=_env_int("DATABASE_POOL_MIN", 2),
            database_pool_max_size=_env_int("DATABASE_POOL_MAX", 10),
            redis_url=_env_str("REDIS_URL"),
            stt_remote_url=_env_str("STT_REMOTE_URL").rstrip("/"),
            stt_remote_token=_env_str("STT_REMOTE_TOKEN"),
            stt_fallback_provider=_env_str("STT_FALLBACK_PROVIDER", "openai").lower(),
            openai_admin_api_key=_env_str("OPENAI_ADMIN_API_KEY"),
            google_billing_project_id=_env_str("GOOGLE_BILLING_PROJECT_ID"),
            google_billing_dataset=_env_str("GOOGLE_BILLING_DATASET"),
            google_billing_table=_env_str("GOOGLE_BILLING_TABLE"),
            google_billing_access_token=_env_str("GOOGLE_BILLING_ACCESS_TOKEN"),
            google_billing_service_filter=_env_str(
                "GOOGLE_BILLING_SERVICE_FILTER", "Generative AI"
            ),
            railway_billing_api_token=_env_str("RAILWAY_BILLING_API_TOKEN"),
            railway_billing_graphql_query=_env_str("RAILWAY_BILLING_GRAPHQL_QUERY"),
            jwt_secret=_env_str("JWT_SECRET", "test-secret-at-least-32-chars-long-1234567890"),
            jwt_algorithm=_env_str("JWT_ALGORITHM", "HS256"),
            allowed_origins=[x.strip() for x in _env_str("ALLOWED_ORIGINS").split(",") if x.strip()] if _env_str("ALLOWED_ORIGINS") else [],
            google_client_id=_env_str("GOOGLE_CLIENT_ID"),
            telegram_bot_token=_env_str("TELEGRAM_BOT_TOKEN"),
            allow_multiple_phrases_per_day=_env_str("ALLOW_MULTIPLE_PHRASES_PER_DAY", "false").lower() == "true",
            audio_storage_endpoint=_env_str("AUDIO_STORAGE_ENDPOINT"),
            audio_storage_region=_env_str("AUDIO_STORAGE_REGION", "auto"),
            audio_storage_bucket=_env_str("AUDIO_STORAGE_BUCKET"),
            audio_storage_access_key=_env_str("AUDIO_STORAGE_ACCESS_KEY"),
            audio_storage_secret_key=_env_str("AUDIO_STORAGE_SECRET_KEY"),
            audio_storage_retention_hours=_env_int("AUDIO_STORAGE_RETENTION_HOURS", 24),
        )
