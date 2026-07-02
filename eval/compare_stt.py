#!/usr/bin/env python3
"""Compare STT transcripts across OpenAI and local Slovenian Whisper models."""

from __future__ import annotations

import argparse
import asyncio
import sys
from dataclasses import replace
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.factory import create_stt_provider
from chatty_rest.stt.openai_provider import OpenAISTTProvider


async def compare(
    settings: Settings,
    store: Store,
    paths: list[Path],
    *,
    providers: list[str],
    openai_models: list[str],
    language: str,
    context: str | None,
) -> None:
    previous = context.strip() if context else None
    for path in paths:
        print(f"\n=== {path.name} ===")
        audio = path.read_bytes()
        for provider_name in providers:
            if provider_name == "openai":
                for model in openai_models:
                    provider = OpenAISTTProvider(replace(settings, stt_model=model), store)
                    result = await provider.transcribe(
                        audio,
                        language=language,
                        previous_assistant_message=previous,
                    )
                    print(f"[openai:{model}] {result.text}")
                continue
            if provider_name == "local":
                provider = create_stt_provider(
                    replace(settings, stt_provider="local"),
                    store,
                )
                result = await provider.transcribe(
                    audio,
                    language=language,
                    previous_assistant_message=previous,
                )
                print(f"[local:{settings.stt_local_model}] {result.text}")
                continue
            print(f"[{provider_name}] unsupported provider", file=sys.stderr)


def main() -> None:
    parser = argparse.ArgumentParser(description="Compare STT providers/models on audio samples")
    parser.add_argument(
        "audio",
        nargs="*",
        type=Path,
        help="Audio files (.ogg, .mp3, etc.). Defaults to eval/stt_samples/* if present.",
    )
    parser.add_argument(
        "--providers",
        default="local,openai",
        help="Comma-separated providers: local, openai",
    )
    parser.add_argument(
        "--models",
        default="gpt-4o-transcribe,whisper-1",
        help="Comma-separated OpenAI transcription model IDs (when openai is included)",
    )
    parser.add_argument("--language", default="sl", help="Language hint")
    parser.add_argument(
        "--context",
        default="",
        help="Previous assistant message for contextual STT prompt testing",
    )
    args = parser.parse_args()

    settings = Settings.from_env()
    store = Store(settings.database_url)

    paths = list(args.audio)
    if not paths:
        sample_dir = Path(__file__).parent / "stt_samples"
        if sample_dir.is_dir():
            paths = sorted(sample_dir.glob("*"))
        else:
            parser.error("No audio files given and eval/stt_samples/ does not exist")

    providers = [part.strip() for part in args.providers.split(",") if part.strip()]
    openai_models = [part.strip() for part in args.models.split(",") if part.strip()]
    context = args.context.strip() or None
    asyncio.run(
        compare(
            settings,
            store,
            paths,
            providers=providers,
            openai_models=openai_models,
            language=args.language,
            context=context,
        )
    )


if __name__ == "__main__":
    main()
