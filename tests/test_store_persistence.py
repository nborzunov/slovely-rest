from __future__ import annotations

from datetime import datetime, timedelta, timezone

import psycopg
import pytest

from chatty_rest.core.store import Store
from chatty_rest.db.migrate import upgrade_head


def test_alembic_upgrade_idempotent(database_url: str) -> None:
    upgrade_head(database_url)
    upgrade_head(database_url)
    with psycopg.connect(database_url) as conn:
        row = conn.execute(
            "SELECT version_num FROM alembic_version"
        ).fetchone()
    assert row is not None
    assert row[0] == "006_unified_identity"


def test_observability_rollout_schema(database_url: str) -> None:
    upgrade_head(database_url)
    expected_tables = {
        "analytics_events",
        "feature_flags",
        "feature_flag_variants",
        "feature_flag_overrides",
        "feature_assignments",
        "feature_exposures",
        "feature_flag_status_history",
        "experiments",
        "experiment_variants",
        "experiment_assignments",
        "experiment_exposures",
        "experiment_status_history",
        "experiment_metrics",
        "audit_log",
        "app_config_metadata",
        "practice_turns",
        "analytics_rollups",
        "practice_replay_summaries",
        "retention_policies",
        "retention_run_history",
        "analytics_rollup_runs",
        "user_identities",
        "chat_turns",
    }
    expected_indexes = {
        "idx_analytics_events_feature_time",
        "idx_feature_assignments_user",
        "idx_feature_exposures_experiment_variant_time",
        "idx_experiment_exposures_variant_time",
        "idx_audit_log_target_time",
        "idx_app_config_metadata_group_order",
        "idx_practice_turns_user_created",
        "idx_practice_turns_status_created",
        "idx_analytics_rollups_metric_window",
        "idx_usage_events_request",
        "idx_llm_logs_request",
        "idx_integration_errors_request",
        "idx_audit_log_request",
        "idx_practice_replay_summaries_request",
        "idx_retention_run_history_category_time",
        "idx_analytics_rollups_freshness",
        "idx_analytics_rollup_runs_status_time",
        "idx_chat_turns_user_created",
    }
    with psycopg.connect(database_url) as conn:
        tables = {
            row[0]
            for row in conn.execute(
                """
                SELECT table_name
                FROM information_schema.tables
                WHERE table_schema = 'public'
                  AND table_name = ANY(%s)
                """,
                (list(expected_tables),),
            ).fetchall()
        }
        indexes = {
            row[0]
            for row in conn.execute(
                """
                SELECT indexname
                FROM pg_indexes
                WHERE schemaname = 'public'
                  AND indexname = ANY(%s)
                """,
                (list(expected_indexes),),
            ).fetchall()
        }
        metadata_row = conn.execute(
            """
            SELECT key, admin_editable, is_secret
            FROM app_config_metadata
            WHERE key = 'llm_provider'
            """
        ).fetchone()
    assert tables == expected_tables
    assert indexes == expected_indexes
    assert metadata_row == ("llm_provider", True, False)


def test_request_trace_and_replay_repository_paths(store: Store) -> None:
    user = store.upsert_user(701, username="trace")
    admission = store.admit_practice_turn(
        user=user,
        event_type="message",
        input_source="text",
        request_id="telegram:701:1:text",
        idempotency_key="telegram:701:1:text",
        bot_private=False,
        is_admin=True,
        short_limit=100,
        short_window=timedelta(hours=1),
        long_limit=100,
        long_window=timedelta(days=1),
    )
    practice_turn_id = int(admission["id"])
    retained_until = datetime.now(timezone.utc) + timedelta(days=1)
    summary = store.upsert_practice_replay_summary(
        practice_turn_id=practice_turn_id,
        request_id="telegram:701:1:text",
        user_id=701,
        status="completed",
        reply_text="Zdravo!",
        correction_payload={"corrected": "Zdravo."},
        tts_degradation_state="none",
        timings={"total_ms": 42},
        retained_until=retained_until,
    )

    assert summary["request_id"] == "telegram:701:1:text"
    retained = store.get_practice_replay_summary(
        request_id="telegram:701:1:text",
        only_retained=True,
    )
    assert retained is not None
    assert retained["reply_text"] == "Zdravo!"

    trace = store.get_request_trace("telegram:701:1:text")
    assert trace["practice_turn"]["id"] == practice_turn_id
    assert trace["usage_outcomes"][0]["practice_turn_id"] == practice_turn_id


def test_replay_summary_rejects_unbounded_audio_reference(store: Store) -> None:
    user = store.upsert_user(702, username="audio")
    admission = store.admit_practice_turn(
        user=user,
        event_type="voice_message",
        input_source="voice",
        request_id="telegram:702:1:voice",
        idempotency_key="telegram:702:1:voice",
        bot_private=False,
        is_admin=True,
        short_limit=100,
        short_window=timedelta(hours=1),
        long_limit=100,
        long_window=timedelta(days=1),
    )

    with pytest.raises(psycopg.errors.CheckViolation):
        store.upsert_practice_replay_summary(
            practice_turn_id=int(admission["id"]),
            request_id="telegram:702:1:voice",
            user_id=702,
            status="completed",
            reply_text="Glasovni odgovor je pripravljen.",
            audio_reference="x" * 2049,
            retained_until=datetime.now(timezone.utc) + timedelta(days=1),
        )


def test_retention_and_rollup_repository_status(store: Store) -> None:
    policies = store.list_retention_policies()
    categories = {policy["category"] for policy in policies}
    assert "practice_replay_summaries" in categories

    started = datetime.now(timezone.utc)
    run_id = store.record_retention_run(
        job_type="retention_purge",
        category="practice_replay_summaries",
        status="succeeded",
        started_at=started,
        completed_at=started,
        rows_affected=3,
        policy_snapshot={"retention_days": 7},
    )
    assert store.list_retention_runs(limit=1)[0]["id"] == run_id

    window_start = started - timedelta(days=1)
    rollup_id = store.record_rollup_run(
        metric_key="successful_practice_turns",
        window_start=window_start,
        window_end=started,
        status="succeeded",
        completed_at=started,
        rows_scanned=10,
        rows_written=1,
    )
    rollup_status = store.rollup_operations_status()
    assert rollup_status["recent_runs"][0]["id"] == rollup_id


def test_voice_transcription_round_trip(store: Store) -> None:
    store.put_voice_transcription(10, 99, "Živjo", ttl_seconds=3600)
    assert store.get_voice_transcription(10, 99) == "Živjo"


def test_voice_transcription_expires(store: Store) -> None:
    store.put_voice_transcription(10, 100, "Old", ttl_seconds=-1)
    assert store.get_voice_transcription(10, 100) is None


def test_stt_report_duplicate_by_message(store: Store) -> None:
    store.insert_stt_report(
        user_id=1,
        chat_id=5,
        message_id=7,
        transcript_text="Kako si",
        voice_file_id="file-1",
    )
    again = store.get_stt_report_by_message(5, 7)
    assert again is not None
    assert again["status"] == "pending"
