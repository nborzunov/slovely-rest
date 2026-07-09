from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone


@dataclass
class RequestContext:
    request_id: str
    operation: str
    caller: str
    user_id: int | None = None
    practice_turn_id: int | None = None
    caller_timeout_ms: int | None = None
    deadline_at: datetime | None = None
    metadata: dict[str, str] = field(default_factory=dict)

    @classmethod
    def for_operation(
        cls,
        *,
        request_id: str,
        operation: str,
        caller: str,
        user_id: int | None = None,
        caller_timeout_ms: int | None = None,
        metadata: dict[str, str] | None = None,
    ) -> RequestContext:
        deadline_at = None
        if caller_timeout_ms is not None and caller_timeout_ms > 0:
            deadline_at = datetime.now(timezone.utc) + timedelta(
                milliseconds=caller_timeout_ms
            )
        return cls(
            request_id=request_id,
            operation=operation,
            caller=caller,
            user_id=user_id,
            caller_timeout_ms=caller_timeout_ms,
            deadline_at=deadline_at,
            metadata=metadata or {},
        )

    def remaining_ms(self) -> int | None:
        if self.deadline_at is None:
            return None
        remaining = self.deadline_at - datetime.now(timezone.utc)
        return max(0, int(remaining.total_seconds() * 1000))
