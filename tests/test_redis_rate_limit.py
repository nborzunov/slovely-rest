from __future__ import annotations

from datetime import datetime, timedelta, timezone

from chatty_rest.core.redis_rate_limit import RedisRateLimiter


class _FakePipeline:
    def __init__(self, client: "_FakeRedis") -> None:
        self._client = client
        self._ops = []

    def zadd(self, key: str, values: dict[str, float]) -> "_FakePipeline":
        self._ops.append(("zadd", key, values))
        return self

    def expire(self, key: str, seconds: int) -> "_FakePipeline":
        self._ops.append(("expire", key, seconds))
        return self

    def execute(self) -> list[object]:
        results: list[object] = []
        for op, key, value in self._ops:
            if op == "zadd":
                results.append(self._client.zadd(key, value))
            elif op == "expire":
                results.append(True)
        return results


class _FakeRedis:
    def __init__(self) -> None:
        self._sets: dict[str, dict[str, float]] = {}

    def ping(self) -> bool:
        return True

    def pipeline(self) -> _FakePipeline:
        return _FakePipeline(self)

    def zadd(self, key: str, values: dict[str, float]) -> int:
        bucket = self._sets.setdefault(key, {})
        added = 0
        for member, score in values.items():
            if member not in bucket:
                added += 1
            bucket[member] = score
        return added

    def zcount(self, key: str, minimum: float, maximum: str) -> int:
        assert maximum == "+inf"
        return sum(score >= minimum for score in self._sets.get(key, {}).values())

    def zrangebyscore(
        self,
        key: str,
        minimum: float,
        maximum: str,
        *,
        start: int,
        num: int,
        withscores: bool,
    ) -> list[tuple[str, float]]:
        assert maximum == "+inf"
        assert withscores
        rows = sorted(
            (item for item in self._sets.get(key, {}).items() if item[1] >= minimum),
            key=lambda item: item[1],
        )
        return rows[start : start + num]


def test_short_window_count_does_not_prune_long_window_history(monkeypatch) -> None:
    fake = _FakeRedis()
    monkeypatch.setattr(
        "chatty_rest.core.redis_rate_limit.redis.from_url", lambda *args, **kwargs: fake
    )
    limiter = RedisRateLimiter("redis://test")
    now = datetime(2026, 7, 6, 12, 0, tzinfo=timezone.utc)

    limiter.record_usage(1, at=now - timedelta(days=2))
    limiter.record_usage(1, at=now - timedelta(minutes=5))

    assert limiter.count_since(1, now - timedelta(hours=12)) == 1
    assert limiter.count_since(1, now - timedelta(days=7)) == 2


def test_oldest_since_uses_requested_window(monkeypatch) -> None:
    fake = _FakeRedis()
    monkeypatch.setattr(
        "chatty_rest.core.redis_rate_limit.redis.from_url", lambda *args, **kwargs: fake
    )
    limiter = RedisRateLimiter("redis://test")
    now = datetime(2026, 7, 6, 12, 0, tzinfo=timezone.utc)
    old = now - timedelta(days=2)
    recent = now - timedelta(minutes=5)

    limiter.record_usage(1, at=old)
    limiter.record_usage(1, at=recent)

    assert limiter.oldest_since(1, now - timedelta(hours=12)) == recent
    assert limiter.oldest_since(1, now - timedelta(days=7)) == old
