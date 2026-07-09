"""Observability and rollout platform schema.

Revision ID: 003_observability_rollout
Revises: 002_data_backfills
Create Date: 2026-07-06
"""

from typing import Sequence, Union

from alembic import op

revision: str = "003_observability_rollout"
down_revision: Union[str, None] = "002_data_backfills"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        """
        CREATE TABLE IF NOT EXISTS analytics_events (
            id BIGSERIAL PRIMARY KEY,
            event_name TEXT NOT NULL,
            occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            source_service TEXT NOT NULL,
            user_id BIGINT,
            request_id TEXT,
            feature_key TEXT,
            experiment_key TEXT,
            variant_key TEXT,
            assignment_id BIGINT,
            integration_error_id BIGINT,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_name_time
        ON analytics_events(event_name, occurred_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_user_time
        ON analytics_events(user_id, occurred_at DESC)
        WHERE user_id IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_feature_time
        ON analytics_events(feature_key, occurred_at DESC)
        WHERE feature_key IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_experiment_time
        ON analytics_events(experiment_key, variant_key, occurred_at DESC)
        WHERE experiment_key IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_source_time
        ON analytics_events(source_service, occurred_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_analytics_events_request
        ON analytics_events(request_id)
        WHERE request_id IS NOT NULL
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_flags (
            key TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            enabled BOOLEAN NOT NULL DEFAULT FALSE,
            rollout_percentage NUMERIC(5, 2) NOT NULL DEFAULT 0,
            targeting_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
            default_variant_key TEXT,
            owner TEXT NOT NULL DEFAULT 'product',
            assignment_salt TEXT NOT NULL DEFAULT 'default',
            archived_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_feature_flags_rollout_percentage
                CHECK (rollout_percentage >= 0 AND rollout_percentage <= 100)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_flags_enabled_archived
        ON feature_flags(enabled, archived_at)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_flag_variants (
            id BIGSERIAL PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            variant_key TEXT NOT NULL,
            name TEXT NOT NULL,
            weight NUMERIC(8, 4) NOT NULL DEFAULT 0,
            config JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (feature_key, variant_key),
            CONSTRAINT ck_feature_flag_variants_weight CHECK (weight >= 0)
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_flag_overrides (
            id BIGSERIAL PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            user_id BIGINT NOT NULL,
            enabled BOOLEAN NOT NULL,
            variant_key TEXT,
            reason TEXT NOT NULL DEFAULT '',
            created_by TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (feature_key, user_id)
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_flag_overrides_user
        ON feature_flag_overrides(user_id)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_assignments (
            id BIGSERIAL PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            user_id BIGINT NOT NULL,
            enabled BOOLEAN NOT NULL,
            variant_key TEXT,
            assignment_reason TEXT NOT NULL,
            bucket INTEGER,
            tracking_context JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (feature_key, user_id),
            CONSTRAINT ck_feature_assignments_bucket
                CHECK (bucket IS NULL OR (bucket >= 0 AND bucket < 10000))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_assignments_user
        ON feature_assignments(user_id)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_exposures (
            id BIGSERIAL PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            user_id BIGINT NOT NULL,
            assignment_id BIGINT REFERENCES feature_assignments(id) ON DELETE SET NULL,
            enabled BOOLEAN NOT NULL,
            experiment_key TEXT,
            variant_key TEXT,
            request_id TEXT,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            exposed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_exposures_feature_time
        ON feature_exposures(feature_key, exposed_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_exposures_experiment_variant_time
        ON feature_exposures(experiment_key, variant_key, exposed_at DESC)
        WHERE experiment_key IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_exposures_user_time
        ON feature_exposures(user_id, exposed_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS feature_flag_status_history (
            id BIGSERIAL PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            action TEXT NOT NULL,
            actor TEXT,
            old_state JSONB NOT NULL DEFAULT '{}'::jsonb,
            new_state JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_feature_flag_status_history_feature_time
        ON feature_flag_status_history(feature_key, created_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiments (
            key TEXT PRIMARY KEY,
            feature_key TEXT NOT NULL REFERENCES feature_flags(key) ON DELETE CASCADE,
            name TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'draft',
            eligibility_rules JSONB NOT NULL DEFAULT '{}'::jsonb,
            primary_metric_key TEXT NOT NULL,
            primary_event_name TEXT,
            guardrail_metrics JSONB NOT NULL DEFAULT '[]'::jsonb,
            owner TEXT NOT NULL DEFAULT 'product',
            assignment_salt TEXT NOT NULL DEFAULT 'default',
            starts_at TIMESTAMPTZ,
            ends_at TIMESTAMPTZ,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_experiments_status
                CHECK (status IN ('draft', 'running', 'stopped', 'archived'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_experiments_feature_status
        ON experiments(feature_key, status)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiment_variants (
            id BIGSERIAL PRIMARY KEY,
            experiment_key TEXT NOT NULL REFERENCES experiments(key) ON DELETE CASCADE,
            variant_key TEXT NOT NULL,
            name TEXT NOT NULL,
            weight NUMERIC(8, 4) NOT NULL,
            config JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (experiment_key, variant_key),
            CONSTRAINT ck_experiment_variants_weight CHECK (weight >= 0)
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiment_assignments (
            id BIGSERIAL PRIMARY KEY,
            experiment_key TEXT NOT NULL REFERENCES experiments(key) ON DELETE CASCADE,
            user_id BIGINT NOT NULL,
            variant_key TEXT NOT NULL,
            assignment_reason TEXT NOT NULL,
            bucket INTEGER,
            feature_assignment_id BIGINT REFERENCES feature_assignments(id) ON DELETE SET NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (experiment_key, user_id),
            CONSTRAINT ck_experiment_assignments_bucket
                CHECK (bucket IS NULL OR (bucket >= 0 AND bucket < 10000))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_experiment_assignments_user
        ON experiment_assignments(user_id)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiment_exposures (
            id BIGSERIAL PRIMARY KEY,
            experiment_key TEXT NOT NULL REFERENCES experiments(key) ON DELETE CASCADE,
            user_id BIGINT NOT NULL,
            variant_key TEXT NOT NULL,
            assignment_id BIGINT REFERENCES experiment_assignments(id) ON DELETE SET NULL,
            feature_exposure_id BIGINT REFERENCES feature_exposures(id) ON DELETE SET NULL,
            request_id TEXT,
            metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
            exposed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_experiment_exposures_variant_time
        ON experiment_exposures(experiment_key, variant_key, exposed_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_experiment_exposures_user_time
        ON experiment_exposures(user_id, exposed_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiment_status_history (
            id BIGSERIAL PRIMARY KEY,
            experiment_key TEXT NOT NULL REFERENCES experiments(key) ON DELETE CASCADE,
            from_status TEXT,
            to_status TEXT NOT NULL,
            actor TEXT,
            reason TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_experiment_status_history_experiment_time
        ON experiment_status_history(experiment_key, created_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS experiment_metrics (
            id BIGSERIAL PRIMARY KEY,
            experiment_key TEXT NOT NULL REFERENCES experiments(key) ON DELETE CASCADE,
            metric_key TEXT NOT NULL,
            event_name TEXT,
            metric_type TEXT NOT NULL DEFAULT 'conversion',
            is_primary BOOLEAN NOT NULL DEFAULT FALSE,
            direction TEXT NOT NULL DEFAULT 'increase',
            config JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            UNIQUE (experiment_key, metric_key),
            CONSTRAINT ck_experiment_metrics_direction
                CHECK (direction IN ('increase', 'decrease', 'neutral'))
        )
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS audit_log (
            id BIGSERIAL PRIMARY KEY,
            actor TEXT,
            action TEXT NOT NULL,
            target_type TEXT NOT NULL,
            target_key TEXT NOT NULL,
            old_value_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
            new_value_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
            source TEXT NOT NULL DEFAULT 'admin',
            request_id TEXT,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_audit_log_target_time
        ON audit_log(target_type, target_key, created_at DESC)
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_audit_log_actor_time
        ON audit_log(actor, created_at DESC)
        WHERE actor IS NOT NULL
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_audit_log_action_time
        ON audit_log(action, created_at DESC)
        """
    )

    op.execute(
        """
        CREATE TABLE IF NOT EXISTS app_config_metadata (
            key TEXT PRIMARY KEY,
            label TEXT NOT NULL,
            description TEXT NOT NULL DEFAULT '',
            group_name TEXT NOT NULL DEFAULT 'general',
            value_type TEXT NOT NULL DEFAULT 'string',
            validation JSONB NOT NULL DEFAULT '{}'::jsonb,
            default_value TEXT,
            default_source TEXT NOT NULL DEFAULT 'code',
            admin_editable BOOLEAN NOT NULL DEFAULT TRUE,
            is_secret BOOLEAN NOT NULL DEFAULT FALSE,
            is_static_wiring BOOLEAN NOT NULL DEFAULT FALSE,
            live_update_behavior TEXT NOT NULL DEFAULT 'cache_ttl',
            display_order INTEGER NOT NULL DEFAULT 1000,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            CONSTRAINT ck_app_config_metadata_value_type
                CHECK (value_type IN ('string', 'integer', 'float', 'boolean', 'text', 'json', 'csv_ints', 'enum')),
            CONSTRAINT ck_app_config_metadata_live_update
                CHECK (live_update_behavior IN ('cache_ttl', 'restart_required', 'static_bootstrap'))
        )
        """
    )
    op.execute(
        """
        CREATE INDEX IF NOT EXISTS idx_app_config_metadata_group_order
        ON app_config_metadata(group_name, display_order, key)
        """
    )

    op.execute(
        """
        INSERT INTO app_config_metadata
            (key, label, description, group_name, value_type, validation, default_value,
             default_source, admin_editable, is_secret, is_static_wiring,
             live_update_behavior, display_order)
        VALUES
            ('bot_private', 'Private mode', 'Block non-admin users for maintenance.', 'access', 'boolean', '{}'::jsonb, 'false', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 10),
            ('maintenance_message', 'Maintenance message', 'Message sent to blocked users while private mode is enabled.', 'access', 'text', '{}'::jsonb, 'The bot is down for maintenance at the moment. Please try again later.', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 20),
            ('admin_telegram_ids', 'Admin Telegram IDs', 'Comma-separated Telegram user IDs with admin bot access.', 'access', 'csv_ints', '{}'::jsonb, '', 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 30),
            ('rate_limit_short_count', 'Short-window message count', 'Maximum billable messages allowed in the short rolling window.', 'rate_limits', 'integer', '{"min": 0}'::jsonb, '50', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 100),
            ('rate_limit_short_hours', 'Short-window hours', 'Length of the short rolling rate-limit window.', 'rate_limits', 'float', '{"min": 0}'::jsonb, '12', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 110),
            ('rate_limit_long_count', 'Long-window message count', 'Maximum billable messages allowed in the long rolling window.', 'rate_limits', 'integer', '{"min": 0}'::jsonb, '250', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 120),
            ('rate_limit_long_days', 'Long-window days', 'Length of the long rolling rate-limit window.', 'rate_limits', 'float', '{"min": 0}'::jsonb, '7', 'code', TRUE, FALSE, FALSE, 'cache_ttl', 130),
            ('llm_provider', 'LLM provider', 'Primary LLM provider.', 'llm', 'enum', '{"choices": ["openai", "gemini"]}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 200),
            ('openai_model', 'OpenAI correction model legacy alias', 'Legacy alias for the OpenAI correction model.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 205),
            ('openai_correction_model', 'OpenAI correction model', 'OpenAI model used for correction passes.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 210),
            ('openai_conversation_model', 'OpenAI conversation model', 'OpenAI model used for conversational replies.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 220),
            ('gemini_model', 'Gemini correction model legacy alias', 'Legacy alias for the Gemini correction model.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 225),
            ('gemini_correction_model', 'Gemini correction model', 'Gemini model used for correction passes.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 230),
            ('gemini_conversation_model', 'Gemini conversation model', 'Gemini model used for conversational replies.', 'llm', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 240),
            ('correction_temperature', 'Correction temperature', 'Sampling temperature for correction responses.', 'llm', 'float', '{"min": 0, "max": 2}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 250),
            ('conversation_temperature', 'Conversation temperature', 'Sampling temperature for conversational replies.', 'llm', 'float', '{"min": 0, "max": 2}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 260),
            ('history_limit', 'History limit', 'Maximum number of conversation history messages retained per user.', 'conversation', 'integer', '{"min": 0}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 300),
            ('stt_provider', 'STT provider', 'Speech-to-text provider.', 'speech', 'enum', '{"choices": ["openai", "remote", "local"]}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 400),
            ('stt_model', 'OpenAI STT model', 'OpenAI speech-to-text model.', 'speech', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 410),
            ('stt_local_model', 'Local STT model', 'Local Whisper-compatible model id.', 'speech', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 420),
            ('stt_prompt', 'STT prompt', 'Prompt used to guide speech transcription.', 'speech', 'text', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 430),
            ('tts_provider', 'TTS provider', 'Text-to-speech provider.', 'speech', 'enum', '{"choices": ["openai"]}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 500),
            ('tts_model', 'TTS model', 'Text-to-speech model.', 'speech', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 510),
            ('tts_voice', 'TTS voice', 'Text-to-speech voice.', 'speech', 'string', '{}'::jsonb, NULL, 'env_bootstrap', TRUE, FALSE, FALSE, 'cache_ttl', 520)
        ON CONFLICT (key) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS app_config_metadata")
    op.execute("DROP TABLE IF EXISTS audit_log")
    op.execute("DROP TABLE IF EXISTS experiment_metrics")
    op.execute("DROP TABLE IF EXISTS experiment_status_history")
    op.execute("DROP TABLE IF EXISTS experiment_exposures")
    op.execute("DROP TABLE IF EXISTS experiment_assignments")
    op.execute("DROP TABLE IF EXISTS experiment_variants")
    op.execute("DROP TABLE IF EXISTS experiments")
    op.execute("DROP TABLE IF EXISTS feature_flag_status_history")
    op.execute("DROP TABLE IF EXISTS feature_exposures")
    op.execute("DROP TABLE IF EXISTS feature_assignments")
    op.execute("DROP TABLE IF EXISTS feature_flag_overrides")
    op.execute("DROP TABLE IF EXISTS feature_flag_variants")
    op.execute("DROP TABLE IF EXISTS feature_flags")
    op.execute("DROP TABLE IF EXISTS analytics_events")
