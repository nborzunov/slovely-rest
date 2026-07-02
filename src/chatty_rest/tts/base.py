from __future__ import annotations

from dataclasses import dataclass
from typing import Protocol


@dataclass
class SynthesisResult:
    audio: bytes
    model: str
    latency_ms: int


class TTSProvider(Protocol):
    async def synthesize(
        self,
        text: str,
        *,
        user_id: int | None = None,
        speed: float = 1.0,
    ) -> SynthesisResult: ...


class TTSProviderError(Exception):
    def __init__(self, message: str, *, retryable: bool = True) -> None:
        super().__init__(message)
        self.retryable = retryable
