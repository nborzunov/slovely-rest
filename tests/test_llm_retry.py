import pytest

from chatty_rest.llm.retry import is_transient_llm_error


def test_transient_rate_limit() -> None:
    assert is_transient_llm_error(RuntimeError("429 rate_limit exceeded"))


def test_transient_unavailable() -> None:
    assert is_transient_llm_error(Exception("503 UNAVAILABLE"))


def test_non_transient_error() -> None:
    assert not is_transient_llm_error(ValueError("invalid json"))
