from __future__ import annotations

import hashlib
import logging
import time
from dataclasses import dataclass
from typing import Any

from chatty_rest.core.analytics import AnalyticsEventTracker
from chatty_rest.core.feature_catalog import SYSTEM_FEATURE_FLAGS
from chatty_rest.core.store import Store

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class FeatureDecision:
    feature_key: str
    enabled: bool
    variant_key: str | None
    experiment_key: str | None
    assignment_id: int | None
    experiment_assignment_id: int | None
    reason: str
    bucket: int | None
    tracking_context: dict[str, Any]


def stable_bucket(*, user_id: int, key: str, salt: str) -> int:
    raw = f"{salt}:{key}:{user_id}".encode("utf-8")
    digest = hashlib.sha256(raw).hexdigest()
    return int(digest[:12], 16) % 10000


class FeatureRolloutService:
    def __init__(
        self,
        store: Store,
        analytics: AnalyticsEventTracker,
        *,
        cache_ttl_seconds: float = 30.0,
    ) -> None:
        self._store = store
        self._analytics = analytics
        self._cache_ttl = cache_ttl_seconds
        self._flags_cache: dict[str, dict] = {}
        self._experiments_cache: dict[str, dict | None] = {}
        self._loaded_at = 0.0

    def invalidate(self) -> None:
        self._flags_cache = {}
        self._experiments_cache = {}
        self._loaded_at = 0.0

    def seed_system_flags(self) -> None:
        for flag in SYSTEM_FEATURE_FLAGS:
            self._store.insert_feature_flag_if_missing(
                key=flag.key,
                name=flag.name,
                description=flag.description,
                enabled=flag.enabled_by_default,
                rollout_percentage=flag.rollout_percentage,
                default_variant_key=flag.default_variant_key,
                owner=flag.owner,
                assignment_salt=flag.assignment_salt,
            )
        self.invalidate()

    def _refresh_if_stale(self) -> None:
        now = time.monotonic()
        if now - self._loaded_at < self._cache_ttl and self._flags_cache:
            return
        flags = self._store.list_feature_flags(include_archived=False)
        self._flags_cache = {flag["key"]: flag for flag in flags}
        self._experiments_cache = {}
        self._loaded_at = now

    def evaluate(self, *, user_id: int, feature_key: str) -> FeatureDecision:
        self._refresh_if_stale()
        flag = self._flags_cache.get(feature_key)
        if flag is None:
            return FeatureDecision(
                feature_key=feature_key,
                enabled=False,
                variant_key=None,
                experiment_key=None,
                assignment_id=None,
                experiment_assignment_id=None,
                reason="missing_flag",
                bucket=None,
                tracking_context={"feature_key": feature_key, "reason": "missing_flag"},
            )

        override = self._store.get_feature_override(feature_key, user_id)
        if override is not None:
            enabled = bool(override["enabled"])
            variant_key = override["variant_key"] or flag["default_variant_key"]
            reason = "override"
            bucket = None
        else:
            existing = self._store.get_feature_assignment(feature_key, user_id)
            if existing is not None:
                if not bool(flag["enabled"]):
                    bucket = existing["bucket"]
                    enabled = False
                    variant_key = None
                    reason = "disabled"
                elif bool(existing["enabled"]):
                    return self._decision_from_assignment(flag, existing, reason="persisted")
                else:
                    bucket = existing["bucket"]
                    if bucket is None:
                        bucket = stable_bucket(
                            user_id=user_id,
                            key=feature_key,
                            salt=str(flag["assignment_salt"]),
                        )
                    enabled = bucket < int(float(flag["rollout_percentage"]) * 100)
                    variant_key = flag["default_variant_key"] if enabled else None
                    reason = "rollout" if enabled else "disabled"
            else:
                bucket = stable_bucket(
                    user_id=user_id,
                    key=feature_key,
                    salt=str(flag["assignment_salt"]),
                )
                enabled = bool(flag["enabled"]) and bucket < int(
                    float(flag["rollout_percentage"]) * 100
                )
                variant_key = flag["default_variant_key"] if enabled else None
                reason = "rollout" if enabled else "disabled"

        assignment_id = self._store.upsert_feature_assignment(
            feature_key=feature_key,
            user_id=user_id,
            enabled=enabled,
            variant_key=variant_key,
            assignment_reason=reason,
            bucket=bucket,
            tracking_context={
                "feature_key": feature_key,
                "enabled": enabled,
                "variant_key": variant_key,
                "reason": reason,
                "bucket": bucket,
            },
        )
        decision = FeatureDecision(
            feature_key=feature_key,
            enabled=enabled,
            variant_key=variant_key,
            experiment_key=None,
            assignment_id=assignment_id,
            experiment_assignment_id=None,
            reason=reason,
            bucket=bucket,
            tracking_context={
                "feature_key": feature_key,
                "enabled": enabled,
                "variant_key": variant_key,
                "assignment_id": assignment_id,
                "reason": reason,
                "bucket": bucket,
            },
        )
        if enabled:
            decision = self._attach_experiment(user_id=user_id, decision=decision)
        self._track_evaluation(user_id, decision)
        return decision

    def _decision_from_assignment(
        self, flag: dict, assignment: dict, *, reason: str
    ) -> FeatureDecision:
        decision = FeatureDecision(
            feature_key=flag["key"],
            enabled=bool(assignment["enabled"]),
            variant_key=assignment["variant_key"],
            experiment_key=None,
            assignment_id=assignment["id"],
            experiment_assignment_id=None,
            reason=reason,
            bucket=assignment["bucket"],
            tracking_context={
                "feature_key": flag["key"],
                "enabled": bool(assignment["enabled"]),
                "variant_key": assignment["variant_key"],
                "assignment_id": assignment["id"],
                "reason": reason,
                "bucket": assignment["bucket"],
            },
        )
        if decision.enabled:
            decision = self._attach_experiment(
                user_id=int(assignment["user_id"]), decision=decision
            )
        self._track_evaluation(int(assignment["user_id"]), decision)
        return decision

    def _attach_experiment(
        self, *, user_id: int, decision: FeatureDecision
    ) -> FeatureDecision:
        experiment = self._experiments_cache.get(decision.feature_key)
        if decision.feature_key not in self._experiments_cache:
            experiment = self._store.get_running_experiment_for_feature(decision.feature_key)
            self._experiments_cache[decision.feature_key] = experiment
        if experiment is None:
            return decision
        assignment = self._store.get_experiment_assignment(experiment["key"], user_id)
        if assignment is None:
            variants = self._store.list_experiment_variants(experiment["key"])
            if not variants:
                return decision
            bucket = stable_bucket(
                user_id=user_id,
                key=experiment["key"],
                salt=str(experiment["assignment_salt"]),
            )
            variant_key = self._choose_weighted_variant(variants, bucket)
            assignment_id = self._store.upsert_experiment_assignment(
                experiment_key=experiment["key"],
                user_id=user_id,
                variant_key=variant_key,
                assignment_reason="weighted",
                bucket=bucket,
                feature_assignment_id=decision.assignment_id,
            )
        else:
            variant_key = assignment["variant_key"]
            assignment_id = assignment["id"]
            bucket = assignment["bucket"]
        return FeatureDecision(
            feature_key=decision.feature_key,
            enabled=decision.enabled,
            variant_key=variant_key,
            experiment_key=experiment["key"],
            assignment_id=decision.assignment_id,
            experiment_assignment_id=assignment_id,
            reason=decision.reason,
            bucket=decision.bucket,
            tracking_context={
                **decision.tracking_context,
                "experiment_key": experiment["key"],
                "variant_key": variant_key,
                "experiment_assignment_id": assignment_id,
                "experiment_bucket": bucket,
            },
        )

    def _choose_weighted_variant(self, variants: list[dict], bucket: int) -> str:
        total = sum(float(row["weight"]) for row in variants)
        if total <= 0:
            return str(variants[0]["variant_key"])
        position = (bucket / 10000) * total
        cumulative = 0.0
        for row in variants:
            cumulative += float(row["weight"])
            if position < cumulative:
                return str(row["variant_key"])
        return str(variants[-1]["variant_key"])

    def record_exposure(
        self,
        *,
        user_id: int,
        decision: FeatureDecision,
        request_id: str | None = None,
        surface: str = "bot",
        metadata: dict[str, Any] | None = None,
    ) -> int:
        exposure_id = self._store.insert_feature_exposure(
            feature_key=decision.feature_key,
            user_id=user_id,
            assignment_id=decision.assignment_id,
            enabled=decision.enabled,
            experiment_key=decision.experiment_key,
            variant_key=decision.variant_key,
            request_id=request_id,
            metadata=metadata or {},
        )
        if decision.experiment_key and decision.experiment_assignment_id:
            self._store.insert_experiment_exposure(
                experiment_key=decision.experiment_key,
                user_id=user_id,
                variant_key=decision.variant_key or "",
                assignment_id=decision.experiment_assignment_id,
                feature_exposure_id=exposure_id,
                request_id=request_id,
                metadata=metadata or {},
            )
        self._analytics.track(
            event_name="feature.exposed",
            source_service="chatty-rest",
            user_id=user_id,
            request_id=request_id,
            feature_key=decision.feature_key,
            experiment_key=decision.experiment_key,
            variant_key=decision.variant_key,
            assignment_id=decision.assignment_id,
            metadata={
                "enabled": decision.enabled,
                "assignment_id": decision.assignment_id,
                "surface": surface,
            },
        )
        return exposure_id

    def _track_evaluation(self, user_id: int, decision: FeatureDecision) -> None:
        try:
            self._analytics.track(
                event_name="feature.evaluated",
                source_service="chatty-rest",
                user_id=user_id,
                feature_key=decision.feature_key,
                experiment_key=decision.experiment_key,
                variant_key=decision.variant_key,
                assignment_id=decision.assignment_id,
                metadata={
                    "enabled": decision.enabled,
                    "reason": decision.reason,
                    "bucket": decision.bucket,
                },
            )
        except Exception:  # noqa: BLE001
            logger.exception("Feature evaluation analytics failed")
