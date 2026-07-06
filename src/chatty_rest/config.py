from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

DEFAULT_STT_PROMPT = (
    "Slovenian language learner practice. Transcribe spoken Slovenian accurately."
)
DEFAULT_LOCAL_STT_MODEL = "samolego/whisper-small-slovenian"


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
    stt_local_model: str
    stt_local_enabled: bool
    stt_prompt: str
    tts_provider: str
    tts_model: str
    tts_voice: str
    database_url: str
    correction_temperature: float
    conversation_temperature: float
    history_limit: int
    prompts_dir: Path
    locales_dir: Path
    rest_api_token: str
    admin_telegram_ids: frozenset[int]
    port: int
    database_pool_min_size: int
    database_pool_max_size: int
    redis_url: str
    stt_remote_url: str
    stt_remote_token: str
    stt_fallback_provider: str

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
            stt_provider=_env_str("STT_PROVIDER", "openai").lower(),
            stt_model=_env_str("STT_MODEL", "gpt-4o-transcribe"),
            stt_local_model=_env_str("STT_LOCAL_MODEL", DEFAULT_LOCAL_STT_MODEL),
            stt_local_enabled=_env_bool("STT_LOCAL_ENABLED", False),
            stt_prompt=_env_str("STT_PROMPT", DEFAULT_STT_PROMPT),
            tts_provider=_env_str("TTS_PROVIDER", "openai"),
            tts_model=_env_str("TTS_MODEL", "tts-1"),
            tts_voice=_env_str("TTS_VOICE", "nova"),
            database_url=_normalize_database_url(database_url),
            correction_temperature=_env_float("CORRECTION_TEMPERATURE", 0.2),
            conversation_temperature=_env_float("CONVERSATION_TEMPERATURE", 0.5),
            history_limit=_env_int("HISTORY_LIMIT", 20),
            prompts_dir=_default_resource_dir("prompts"),
            locales_dir=_default_resource_dir("locales"),
            rest_api_token=rest_api_token,
            admin_telegram_ids=admin_ids,
            port=_env_int("PORT", 8080),
            database_pool_min_size=_env_int("DATABASE_POOL_MIN", 2),
            database_pool_max_size=_env_int("DATABASE_POOL_MAX", 10),
            redis_url=_env_str("REDIS_URL"),
            stt_remote_url=_env_str("STT_REMOTE_URL").rstrip("/"),
            stt_remote_token=_env_str("STT_REMOTE_TOKEN"),
            stt_fallback_provider=_env_str("STT_FALLBACK_PROVIDER", "openai").lower(),
        )
