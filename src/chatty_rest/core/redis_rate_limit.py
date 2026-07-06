from __future__ import annotations

import logging
import uuid
from datetime import datetime, timezone

import redis

logger = logging.getLogger(__name__)


class RedisRateLimiter:
    """Sliding-window usage counters shared across REST replicas."""

    def __init__(self, redis_url: str) -> None:
        self._client = redis.from_url(redis_url, decode_responses=True)
        self._client.ping()

    def count_since(self, user_id: int, since: datetime) -> int:
        key = self._usage_key(user_id)
        return int(self._client.zcount(key, since.timestamp(), "+inf"))

    def record_usage(self, user_id: int, *, at: datetime | None = None) -> None:
        moment = at or datetime.now(timezone.utc)
        score = moment.timestamp()
        member = f"{score:.6f}:{uuid.uuid4().hex}"
        key = self._usage_key(user_id)
        pipe = self._client.pipeline()
        pipe.zadd(key, {member: score})
        pipe.expire(key, 8 * 86400)
        pipe.execute()

    def oldest_since(self, user_id: int, since: datetime) -> datetime | None:
        key = self._usage_key(user_id)
        oldest = self._client.zrangebyscore(
            key, since.timestamp(), "+inf", start=0, num=1, withscores=True
        )
        if not oldest:
            return None
        return datetime.fromtimestamp(oldest[0][1], tz=timezone.utc)

    @staticmethod
    def _usage_key(user_id: int) -> str:
        return f"chatty:usage:{user_id}"


def try_create_rate_limiter(redis_url: str) -> RedisRateLimiter | None:
    if not redis_url:
        return None
    try:
        return RedisRateLimiter(redis_url)
    except Exception:
        logger.exception("Redis unavailable; falling back to Postgres rate limits")
        return None
