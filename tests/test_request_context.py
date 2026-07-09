from __future__ import annotations

from chatty_rest.core.request_context import RequestContext


def test_request_context_carries_identity_and_deadline() -> None:
    context = RequestContext.for_operation(
        request_id="telegram:1:2:text",
        operation="practice_message",
        caller="chatty-telegram",
        user_id=1,
        caller_timeout_ms=5_000,
        metadata={"input_source": "text"},
    )

    assert context.request_id == "telegram:1:2:text"
    assert context.practice_turn_id is None
    assert context.remaining_ms() is not None
    assert context.remaining_ms() <= 5_000
    assert context.metadata["input_source"] == "text"
