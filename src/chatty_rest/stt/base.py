from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


@dataclass
class TranscriptionResult:
    text: str
    model: str
    latency_ms: int


class STTProvider(Protocol):
    async def transcribe(
        self,
        audio_bytes: bytes,
        *,
        language: str = "sl",
        user_id: int | None = None,
        previous_assistant_message: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
    ) -> TranscriptionResult: ...


class STTProviderError(Exception):
    def __init__(self, message: str, *, retryable: bool = True) -> None:
        super().__init__(message)
        self.retryable = retryable
