from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from chatty_rest.core.redis_rate_limit import RedisRateLimiter
from chatty_rest.core.runtime_config import RuntimeConfig
from chatty_rest.core.store import Store
from chatty_rest.models import AccessCheckResult, UsageEventType, UserRecord


class AccessControlService:
    def __init__(
        self,
        store: Store,
        runtime_config: RuntimeConfig,
        *,
        redis_rate_limiter: RedisRateLimiter | None = None,
    ) -> None:
        self._store = store
        self._runtime_config = runtime_config
        self._redis = redis_rate_limiter

    def is_admin_user(self, user: UserRecord) -> bool:
        if user.is_admin:
            return True
        if user.id in self._runtime_config.admin_telegram_ids:
            return True
        telegram_id = self._store.get_telegram_provider_id(user.id)
        if telegram_id is not None:
            try:
                return int(telegram_id) in self._runtime_config.admin_telegram_ids
            except ValueError:
                pass
        return False

    def check_general(self, user: UserRecord) -> AccessCheckResult:
        if self._is_banned(user):
            return AccessCheckResult(allowed=False, reason="banned")
        if self._runtime_config.bot_private and not self.is_admin_user(user):
            return AccessCheckResult(allowed=False, reason="private")
        return AccessCheckResult(allowed=True)

    def check_billable(self, user: UserRecord) -> AccessCheckResult:
        general = self.check_general(user)
        if not general.allowed:
            return general
        return self._check_rate_limits(user.id)

    def record_billable_usage(
        self, user_id: int, event_type: UsageEventType
    ) -> None:
        self._store.insert_usage_event(user_id, event_type)
        if self._redis is not None:
            self._redis.record_usage(user_id)
        self._store.touch_last_message(user_id)

    def admit_billable_usage(
        self,
        user: UserRecord,
        event_type: UsageEventType,
        *,
        input_source: str,
        request_id: str,
        idempotency_key: str,
    ) -> dict[str, Any]:
        result = self._store.admit_practice_turn(
            user=user,
            event_type=event_type,
            input_source=input_source,
            request_id=request_id,
            idempotency_key=idempotency_key,
            bot_private=self._runtime_config.bot_private,
            is_admin=self.is_admin_user(user),
            short_limit=self._runtime_config.rate_limit_short_count,
            short_window=timedelta(hours=self._runtime_config.rate_limit_short_hours),
            long_limit=self._runtime_config.rate_limit_long_count,
            long_window=timedelta(days=self._runtime_config.rate_limit_long_days),
        )
        if (
            result.get("allowed")
            and result.get("usage_recorded")
            and self._redis is not None
        ):
            self._redis.record_usage(user.id)
        return result

    def _is_banned(self, user: UserRecord) -> bool:
        if user.ban_status == "permanent":
            return True
        if user.ban_status == "temporary":
            if user.ban_until is None:
                return True
            return datetime.now(timezone.utc) < user.ban_until
        return False

    def _check_rate_limits(self, user_id: int) -> AccessCheckResult:
        now = datetime.now(timezone.utc)
        short_hours = self._runtime_config.rate_limit_short_hours
        long_days = self._runtime_config.rate_limit_long_days
        short_limit = self._runtime_config.rate_limit_short_count
        long_limit = self._runtime_config.rate_limit_long_count

        short_since = now - timedelta(hours=short_hours)
        long_since = now - timedelta(days=long_days)

        short_count = self._usage_count_since(user_id, short_since)
        if short_count >= short_limit:
            reset_at = self._reset_time(user_id, short_since, short_hours * 3600)
            return AccessCheckResult(
                allowed=False,
                reason="rate_limited",
                reset_at=reset_at,
                limit_window="short",
            )

        long_count = self._usage_count_since(user_id, long_since)
        if long_count >= long_limit:
            reset_at = self._reset_time(user_id, long_since, long_days * 86400)
            return AccessCheckResult(
                allowed=False,
                reason="rate_limited",
                reset_at=reset_at,
                limit_window="long",
            )

        return AccessCheckResult(allowed=True)

    def _reset_time(
        self, user_id: int, since: datetime, window_seconds: float
    ) -> datetime:
        oldest = self._oldest_usage_since(user_id, since)
        if oldest is None:
            return datetime.now(timezone.utc)
        return oldest + timedelta(seconds=window_seconds)

    def _usage_count_since(self, user_id: int, since: datetime) -> int:
        if self._redis is not None:
            return self._redis.count_since(user_id, since)
        return self._store.count_usage_events_since(user_id, since)

    def _oldest_usage_since(self, user_id: int, since: datetime) -> datetime | None:
        if self._redis is not None:
            return self._redis.oldest_since(user_id, since)
        return self._store.oldest_usage_event_since(user_id, since)
