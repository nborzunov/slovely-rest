from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Protocol, TYPE_CHECKING
if TYPE_CHECKING:
    from chatty_rest.core.request_context import RequestContext


@dataclass
class LLMMessage:
    role: str
    content: str


@dataclass
class LLMResponse:
    content: str
    model: str
    latency_ms: int


class LLMProvider(Protocol):
    async def complete(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool = False,
        user_id: int | None = None,
        pass_type: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        request_context: RequestContext | None = None,
    ) -> LLMResponse: ...

    def complete_sync(
        self,
        messages: list[LLMMessage],
        *,
        temperature: float,
        json_mode: bool = False,
        user_id: int | None = None,
        pass_type: str | None = None,
        request_id: str | None = None,
        practice_turn_id: int | None = None,
        timeout: float | None = None,
    ) -> LLMResponse: ...


class LLMProviderError(Exception):
    def __init__(self, message: str, *, retryable: bool = True) -> None:
        super().__init__(message)
        self.retryable = retryable


def parse_json_content(content: str) -> dict[str, Any]:
    import json

    return json.loads(content)
