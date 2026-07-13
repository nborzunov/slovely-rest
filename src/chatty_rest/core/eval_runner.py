from __future__ import annotations

import asyncio
import logging
import os
from pathlib import Path
from typing import Any

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.core.eval_metrics import calculate_wer, calculate_cer
from chatty_rest.core.eval_helpers import parse_ground_truth_from_filename, calculate_semantic_score
from chatty_rest.llm.factory import create_provider as create_llm_provider
from chatty_rest.stt.openai_provider import OpenAISTTProvider
from chatty_rest.stt.gemini_provider import GeminiSTTProvider
from chatty_rest.stt.elevenlabs_provider import ElevenLabsSTTProvider
from chatty_rest.stt.chained_provider import ChainedSTTProvider
from chatty_rest.stt.deepgram_provider import DeepgramSTTProvider
from chatty_rest.stt.assemblyai_provider import AssemblyAISTTProvider
from chatty_rest.stt.factory import create_stt_provider

logger = logging.getLogger(__name__)


def get_stt_provider(
    provider_name: str,
    model_name: str,
    settings: Settings,
    store: Store,
) -> Any:
    norm = provider_name.lower()
    if norm == "openai":
        from dataclasses import replace
        return OpenAISTTProvider(replace(settings, stt_model=model_name), store)
    elif norm == "gemini":
        return GeminiSTTProvider(settings, store, model_override=model_name)
    elif norm == "elevenlabs":
        return ElevenLabsSTTProvider(settings, store, model_override=model_name)
    elif norm == "chain":
        return ChainedSTTProvider(settings, store, requested_model=model_name)
    elif norm == "deepgram":
        return DeepgramSTTProvider(settings, store, model_override=model_name)
    elif norm == "assemblyai":
        return AssemblyAISTTProvider(settings, store, model_override=model_name)
    raise ValueError(f"Unknown STT provider: {provider_name}")


async def run_single_eval_item(
    *,
    run_id: int,
    provider_name: str,
    model_name: str,
    audio_file: Path,
    settings: Settings,
    store: Store,
    llm_provider: Any,
    semaphore: asyncio.Semaphore,
) -> None:
    filename = audio_file.name
    ground_truth = parse_ground_truth_from_filename(filename)

    async with semaphore:
        try:
            provider = get_stt_provider(provider_name, model_name, settings, store)
            audio_bytes = audio_file.read_bytes()

            result = await provider.transcribe(
                audio_bytes,
                filename=audio_file.name,
                content_type=None,
                language="sl",
            )
            transcription = result.text
            latency_ms = result.latency_ms

            # Compute metrics
            wer = calculate_wer(ground_truth, transcription)
            cer = calculate_cer(ground_truth, transcription)
            semantic_score = await calculate_semantic_score(
                ground_truth, transcription, llm_provider
            )

            store.add_stt_eval_item(
                run_id=run_id,
                provider=provider_name,
                model=model_name,
                audio_file=filename,
                ground_truth=ground_truth,
                transcription=transcription,
                raw_response=result.raw_response,
                latency_ms=latency_ms,
                error_message=None,
                status="success",
                wer=wer,
                cer=cer,
                semantic_score=semantic_score,
            )
        except Exception as exc:
            logger.exception(
                "STT eval item failed: %s/%s on %s", provider_name, model_name, filename
            )
            store.add_stt_eval_item(
                run_id=run_id,
                provider=provider_name,
                model=model_name,
                audio_file=filename,
                ground_truth=ground_truth,
                transcription=None,
                raw_response=getattr(exc, "raw_response", None),
                latency_ms=None,
                error_message=str(exc),
                status="failure",
                wer=None,
                cer=None,
                semantic_score=None,
            )


async def run_stt_eval_benchmark(
    settings: Settings,
    store: Store,
    models: list[dict],
    run_id: int,
) -> None:
    try:
        # Load samples from eval/stt_samples relative to workspace root
        samples_dir = Path(__file__).resolve().parents[2] / "eval" / "stt_samples"
        if not samples_dir.is_dir():
            samples_dir = Path.cwd() / "eval" / "stt_samples"

        if not samples_dir.is_dir():
            logger.error("STT samples directory not found: %s", samples_dir)
            store.complete_stt_eval_run(run_id, "failed")
            return

        audio_files = sorted(
            [
                p
                for p in samples_dir.iterdir()
                if p.suffix.lower() in {".mp3", ".ogg", ".wav"}
            ]
        )
        if not audio_files:
            logger.error("No audio samples found in %s", samples_dir)
            store.complete_stt_eval_run(run_id, "failed")
            return

        llm_provider = create_llm_provider(settings, store)
        semaphore = asyncio.Semaphore(3)  # Throttle concurrent calls

        tasks = []
        for model_info in models:
            provider_name = model_info["provider"]
            model_name = model_info["model"]
            for audio_file in audio_files:
                tasks.append(
                    run_single_eval_item(
                        run_id=run_id,
                        provider_name=provider_name,
                        model_name=model_name,
                        audio_file=audio_file,
                        settings=settings,
                        store=store,
                        llm_provider=llm_provider,
                        semaphore=semaphore,
                    )
                )

        await asyncio.gather(*tasks, return_exceptions=True)
        store.complete_stt_eval_run(run_id, "completed")
    except Exception:
        logger.exception("STT benchmark failed")
        store.complete_stt_eval_run(run_id, "failed")
