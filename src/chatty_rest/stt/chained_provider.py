from __future__ import annotations

import json
from dataclasses import dataclass
from statistics import median
from typing import Any

from chatty_rest.config import Settings
from chatty_rest.core.store import Store
from chatty_rest.stt.base import STTProviderError, TranscriptionResult
from chatty_rest.stt.elevenlabs_provider import ElevenLabsSTTProvider
from chatty_rest.stt.gemini_provider import GeminiSTTProvider
from chatty_rest.stt.openai_provider import OpenAISTTProvider
from chatty_rest.stt.validation import contains_cyrillic


@dataclass(frozen=True)
class ElevenLabsConfidenceAnalysis:
    reasons: list[str]
    avg_logprob: float | None
    median_logprob: float | None
    worst_logprob: float | None
    worst_quartile_avg_logprob: float | None
    low_confidence_ratio: float | None
    word_count: int

    @property
    def is_suspicious(self) -> bool:
        strong_reasons = {
            "cyrillic_output",
            "missing_raw_payload",
            "missing_word_logprobs",
            "low_avg_logprob",
            "low_median_logprob",
            "high_low_confidence_word_ratio",
            "single_word_instability",
        }
        if any(reason in strong_reasons for reason in self.reasons):
            return True
        return len(self.reasons) >= 2

    def as_dict(self) -> dict[str, Any]:
        return {
            "is_suspicious": self.is_suspicious,
            "reasons": self.reasons,
            "avg_logprob": self.avg_logprob,
            "median_logprob": self.median_logprob,
            "worst_logprob": self.worst_logprob,
            "worst_quartile_avg_logprob": self.worst_quartile_avg_logprob,
            "low_confidence_ratio": self.low_confidence_ratio,
            "word_count": self.word_count,
        }


class ChainedSTTProvider:
    def __init__(
        self,
        settings: Settings,
        store: Store,
        *,
        requested_model: str | None = None,
    ) -> None:
        from dataclasses import replace

        spec = _resolve_chain_model(requested_model or "scribe_v2->fallback->gpt-4o-transcribe")
        self._elevenlabs_model = spec.elevenlabs_model
        self._fallback_model = spec.fallback_model
        self._fallback_provider_name = spec.fallback_provider
        self._model = spec.requested_model
        self._first = ElevenLabsSTTProvider(settings, store, model_override=spec.elevenlabs_model)
        if spec.fallback_provider == "gemini":
            self._fallback = GeminiSTTProvider(settings, store, model_override=spec.fallback_model)
        else:
            self._fallback = OpenAISTTProvider(replace(settings, stt_model=spec.fallback_model), store)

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
        stages: list[dict[str, Any]] = []

        try:
            first_result = await self._first.transcribe(
                audio_bytes,
                filename=filename,
                content_type=content_type,
                language=language,
                user_id=user_id,
                previous_assistant_message=previous_assistant_message,
                request_id=request_id,
                practice_turn_id=practice_turn_id,
            )
            analysis = _analyze_elevenlabs_result(first_result.raw_response, first_result.text)
            stages.append(
                {
                    "name": "elevenlabs",
                    "provider": "elevenlabs",
                    "model": self._elevenlabs_model,
                    "status": "success",
                    "selected": not analysis.is_suspicious,
                    "text": first_result.text,
                    "latency_ms": first_result.latency_ms,
                    "analysis": analysis.as_dict(),
                    "raw_response": _decode_json_maybe(first_result.raw_response),
                }
            )
            if not analysis.is_suspicious:
                return TranscriptionResult(
                    text=first_result.text,
                    model=self._model,
                    latency_ms=first_result.latency_ms,
                    raw_response=_build_chain_payload(
                        model=self._model,
                        selected_stage="elevenlabs",
                        fallback_triggered=False,
                        decision={
                            "reason": "elevenlabs_accepted",
                            "elevenlabs_analysis": analysis.as_dict(),
                        },
                        stages=stages,
                    ),
                )
            fallback_reason = {
                "reason": "elevenlabs_suspicious",
                "elevenlabs_analysis": analysis.as_dict(),
            }
        except STTProviderError as exc:
            stages.append(
                {
                    "name": "elevenlabs",
                    "provider": "elevenlabs",
                    "model": self._elevenlabs_model,
                    "status": "failure",
                    "selected": False,
                    "error_message": str(exc),
                    "raw_response": _decode_json_maybe(exc.raw_response),
                }
            )
            fallback_reason = {
                "reason": "elevenlabs_failed",
                "elevenlabs_error": str(exc),
            }

        try:
            fallback_result = await self._fallback.transcribe(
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
            stages.append(
                {
                    "name": f"{self._fallback_provider_name}_fallback",
                    "provider": self._fallback_provider_name,
                    "model": self._fallback_model,
                    "status": "failure",
                    "selected": False,
                    "error_message": str(exc),
                    "raw_response": _decode_json_maybe(exc.raw_response),
                }
            )
            raise STTProviderError(
                f"Chained STT failed after ElevenLabs fallback to {self._fallback_provider_name.title()}.",
                retryable=exc.retryable,
                raw_response=_build_chain_payload(
                    model=self._model,
                    selected_stage=None,
                    fallback_triggered=True,
                    decision=fallback_reason,
                    stages=stages,
                ),
            ) from exc

        stages.append(
            {
                "name": f"{self._fallback_provider_name}_fallback",
                "provider": self._fallback_provider_name,
                "model": self._fallback_model,
                "status": "success",
                "selected": True,
                "text": fallback_result.text,
                "latency_ms": fallback_result.latency_ms,
                "raw_response": _decode_json_maybe(fallback_result.raw_response),
            }
        )
        total_latency = sum(
            int(stage.get("latency_ms", 0) or 0) for stage in stages if stage.get("status") == "success"
        )
        return TranscriptionResult(
            text=fallback_result.text,
            model=self._model,
            latency_ms=total_latency,
            raw_response=_build_chain_payload(
                model=self._model,
                selected_stage=f"{self._fallback_provider_name}_fallback",
                fallback_triggered=True,
                decision=fallback_reason,
                stages=stages,
            ),
        )


def _analyze_elevenlabs_result(raw_response: str | None, text: str) -> ElevenLabsConfidenceAnalysis:
    payload = _decode_json_maybe(raw_response)
    if not isinstance(payload, dict):
        return ElevenLabsConfidenceAnalysis(
            reasons=["missing_raw_payload"],
            avg_logprob=None,
            median_logprob=None,
            worst_logprob=None,
            worst_quartile_avg_logprob=None,
            low_confidence_ratio=None,
            word_count=0,
        )

    if contains_cyrillic(text):
        return ElevenLabsConfidenceAnalysis(
            reasons=["cyrillic_output"],
            avg_logprob=None,
            median_logprob=None,
            worst_logprob=None,
            worst_quartile_avg_logprob=None,
            low_confidence_ratio=None,
            word_count=0,
        )

    word_logprobs = _extract_word_logprobs(payload)
    if not word_logprobs:
        return ElevenLabsConfidenceAnalysis(
            reasons=["missing_word_logprobs"],
            avg_logprob=None,
            median_logprob=None,
            worst_logprob=None,
            worst_quartile_avg_logprob=None,
            low_confidence_ratio=None,
            word_count=0,
        )

    avg_logprob = sum(word_logprobs) / len(word_logprobs)
    median_logprob = median(word_logprobs)
    worst_logprob = min(word_logprobs)
    worst_slice = sorted(word_logprobs)[: max(1, len(word_logprobs) // 4)]
    worst_quartile_avg_logprob = sum(worst_slice) / len(worst_slice)
    low_confidence_ratio = sum(1 for value in word_logprobs if value <= -0.12) / len(word_logprobs)

    reasons: list[str] = []
    if avg_logprob <= -0.15:
        reasons.append("low_avg_logprob")
    if median_logprob <= -0.10:
        reasons.append("low_median_logprob")
    if worst_quartile_avg_logprob <= -0.20:
        reasons.append("weak_low_tail_logprob")
    if worst_logprob <= -0.65:
        reasons.append("very_low_single_word_logprob")
    if worst_logprob <= -0.40 and avg_logprob <= -0.10:
        reasons.append("single_word_instability")
    if low_confidence_ratio >= 0.34:
        reasons.append("high_low_confidence_word_ratio")

    return ElevenLabsConfidenceAnalysis(
        reasons=reasons,
        avg_logprob=avg_logprob,
        median_logprob=median_logprob,
        worst_logprob=worst_logprob,
        worst_quartile_avg_logprob=worst_quartile_avg_logprob,
        low_confidence_ratio=low_confidence_ratio,
        word_count=len(word_logprobs),
    )


def _extract_word_logprobs(payload: dict[str, Any]) -> list[float]:
    words = payload.get("words")
    if not isinstance(words, list):
        return []
    values: list[float] = []
    for word in words:
        if not isinstance(word, dict) or word.get("type") != "word":
            continue
        logprob = word.get("logprob")
        if isinstance(logprob, (int, float)):
            values.append(float(logprob))
    return values


def _decode_json_maybe(raw: str | None) -> Any:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except Exception:  # noqa: BLE001
        return raw


def _build_chain_payload(
    *,
    model: str,
    selected_stage: str | None,
    fallback_triggered: bool,
    decision: dict[str, Any],
    stages: list[dict[str, Any]],
) -> str:
    return json.dumps(
        {
            "provider_type": "chain",
            "model": model,
            "selected_stage": selected_stage,
            "fallback_triggered": fallback_triggered,
            "decision": decision,
            "stages": stages,
        },
        ensure_ascii=False,
    )


@dataclass(frozen=True)
class ChainModelSpec:
    requested_model: str
    elevenlabs_model: str
    fallback_model: str
    fallback_provider: str


def _resolve_chain_model(model_name: str) -> ChainModelSpec:
    base_model = model_name

    elevenlabs_model = "scribe_v2"
    fallback_model = "gpt-4o-transcribe"
    marker = "->fallback->"
    if marker in base_model:
        first, second = base_model.split(marker, 1)
        if first:
            elevenlabs_model = first
        if second:
            fallback_model = second

    fallback_provider = "gemini" if fallback_model.startswith("gemini-") else "openai"
    normalized_requested = f"{elevenlabs_model}->fallback->{fallback_model}"
    return ChainModelSpec(
        requested_model=normalized_requested,
        elevenlabs_model=elevenlabs_model,
        fallback_model=fallback_model,
        fallback_provider=fallback_provider,
    )
