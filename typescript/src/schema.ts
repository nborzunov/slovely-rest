import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const users = pgTable("users", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  username: text("username"),
  firstName: text("first_name"),
  firstSeenAt: timestamptz("first_seen_at").notNull(),
  lastSeenAt: timestamptz("last_seen_at").notNull(),
  lastMessageAt: timestamptz("last_message_at"),
  banStatus: text("ban_status").notNull().default("none"),
  banUntil: timestamptz("ban_until"),
  isAdmin: boolean("is_admin").notNull().default(false),
});

export const userSettings = pgTable("user_settings", {
  userId: bigint("user_id", { mode: "number" }).primaryKey(),
  level: text("level").notNull(),
  topic: text("topic").notNull(),
  corrections: text("corrections"),
  correctionsExplicit: boolean("corrections_explicit").notNull().default(false),
  replyMode: text("reply_mode").notNull().default("voice"),
  voiceSpeed: text("voice_speed").notNull().default("normal"),
  uiLang: text("ui_lang").notNull(),
  explanationLang: text("explanation_lang").notNull(),
  explanationsInYourLanguage: boolean("explanations_in_your_language").notNull().default(true),
  pronouns: text("pronouns"),
  sessionTopicText: text("session_topic_text"),
  pendingAction: text("pending_action"),
  awaitingTopicChangeOpener: boolean("awaiting_topic_change_opener").notNull().default(false),
  correctGuidanceShown: boolean("correct_guidance_shown").notNull().default(false),
  repeatTipGuidanceShown: boolean("repeat_tip_guidance_shown").notNull().default(false),
  practiceTurnCount: integer("practice_turn_count").notNull().default(0),
  lastEncouragementTurn: integer("last_encouragement_turn").notNull().default(0),
  learnerMemory: jsonb("learner_memory").notNull().default({}),
  celebratedMilestones: jsonb("celebrated_milestones").notNull().default([]),
});

export const learnerPatternOccurrences = pgTable(
  "learner_pattern_occurrences",
  {
    userId: bigint("user_id", { mode: "number" }).notNull(),
    patternKey: text("pattern_key").notNull(),
    kind: text("kind").notNull(),
    occurrenceCount: integer("occurrence_count").notNull().default(0),
    firstExplanation: text("first_explanation"),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.patternKey, table.kind] }),
    index("idx_learner_pattern_user").on(table.userId),
  ],
);

export const conversationHistory = pgTable(
  "conversation_history",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    role: text("role").notNull(),
    content: text("content").notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [index("idx_history_user").on(table.userId, table.id)],
);

export const voiceReplyTranscriptions = pgTable(
  "voice_reply_transcriptions",
  {
    chatId: bigint("chat_id", { mode: "number" }).notNull(),
    messageId: bigint("message_id", { mode: "number" }).notNull(),
    text: text("text").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.chatId, table.messageId] })],
);

export const appConfig = pgTable("app_config", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const usageEvents = pgTable("usage_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  eventType: text("event_type").notNull(),
  occurredAt: timestamptz("occurred_at").notNull(),
});

export const subscriptions = pgTable(
  "subscriptions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    status: text("status").notNull(),
    expiresAt: timestamptz("expires_at").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [index("idx_subscriptions_user_status").on(table.userId, table.status)],
);

export const retentionOffers = pgTable(
  "retention_offers",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    trigger: text("trigger").notNull(),
    discountPercent: integer("discount_percent").notNull(),
    eligibleUntil: timestamptz("eligible_until").notNull(),
    exposedAt: timestamptz("exposed_at"),
    redeemedAt: timestamptz("redeemed_at"),
    providerOfferId: text("provider_offer_id"),
    status: text("status").notNull(),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [index("idx_retention_offers_user_status").on(table.userId, table.status)],
);

export const integrationErrors = pgTable("integration_errors", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }),
  step: text("step").notNull(),
  provider: text("provider"),
  errorType: text("error_type").notNull(),
  errorMessage: text("error_message").notNull(),
  traceback: text("traceback"),
  details: text("details"),
  createdAt: timestamptz("created_at").notNull(),
});

export const analyticsEvents = pgTable("analytics_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  eventName: text("event_name").notNull(),
  sourceService: text("source_service").notNull(),
  userId: bigint("user_id", { mode: "number" }),
  requestId: text("request_id"),
  featureKey: text("feature_key"),
  experimentKey: text("experiment_key"),
  variantKey: text("variant_key"),
  assignmentId: bigint("assignment_id", { mode: "number" }),
  integrationErrorId: bigint("integration_error_id", { mode: "number" }),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  metadata: jsonb("metadata").notNull().default({}),
  occurredAt: timestamptz("occurred_at").notNull(),
  createdAt: timestamptz("created_at").notNull(),
});

export const featureFlags = pgTable("feature_flags", {
  key: text("key").primaryKey(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  enabled: boolean("enabled").notNull().default(false),
  rolloutPercentage: numeric("rollout_percentage", { precision: 5, scale: 2 })
    .notNull()
    .default("0"),
  targetingRules: jsonb("targeting_rules").notNull().default({}),
  defaultVariantKey: text("default_variant_key"),
  owner: text("owner").notNull().default("product"),
  assignmentSalt: text("assignment_salt").notNull().default("default"),
  archivedAt: timestamptz("archived_at"),
  createdAt: timestamptz("created_at").notNull(),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const phraseOfTheDay = pgTable("phrase_of_the_day", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  phraseText: text("phrase_text").notNull(),
  translation: text("translation"),
  examples: jsonb("examples"),
  dateSent: timestamptz("date_sent").notNull(),
  usefulCount: integer("useful_count").notNull().default(0),
  notUsefulCount: integer("not_useful_count").notNull().default(0),
  telegramBroadcasted: boolean("telegram_broadcasted").notNull().default(false),
});

export const learnerDailyPhrases = pgTable(
  "learner_daily_phrases",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    phraseText: text("phrase_text").notNull(),
    translation: text("translation"),
    examples: jsonb("examples"),
    feedback: text("feedback"),
    telegramDelivered: boolean("telegram_delivered").notNull().default(false),
    localDate: text("local_date").notNull(),
    source: text("source").notNull().default("daily"),
    query: text("query"),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    unique().on(table.userId, table.phraseText),
    index("idx_learner_daily_phrases_pending").on(table.telegramDelivered),
  ],
);

export const learnerLifecycleState = pgTable("learner_lifecycle_state", {
  userId: bigint("user_id", { mode: "number" }).primaryKey(),
  day3CooldownUntil: timestamptz("day3_cooldown_until"),
  day7CooldownUntil: timestamptz("day7_cooldown_until"),
  day1Sent: boolean("day1_sent").notNull().default(false),
  day2Sent: boolean("day2_sent").notNull().default(false),
  day3Sent: boolean("day3_sent").notNull().default(false),
  day7Sent: boolean("day7_sent").notNull().default(false),
  day30Sent: boolean("day30_sent").notNull().default(false),
  lastPracticeAt: timestamptz("last_practice_at"),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const lifecycleOutreachPackages = pgTable(
  "lifecycle_outreach_packages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    localDate: text("local_date").notNull(),
    promptType: text("prompt_type").notNull(),
    packageType: text("package_type").notNull(),
    bubbles: jsonb("bubbles").notNull(),
    ignoreStaleChatTopics: boolean("ignore_stale_chat_topics").notNull().default(false),
    telegramDelivered: boolean("telegram_delivered").notNull().default(false),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    unique().on(table.userId, table.localDate),
    index("idx_lifecycle_packages_pending").on(table.telegramDelivered),
  ],
);

export const userIdentities = pgTable(
  "user_identities",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    providerMeta: jsonb("provider_meta").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [unique().on(table.provider, table.providerId)],
);

export const chatTurns = pgTable("chat_turns", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  inputSource: text("input_source").notNull(),
  userContent: text("user_content").notNull(),
  aiReplyText: text("ai_reply_text").notNull(),
  correction: jsonb("correction"),
  hasAudio: boolean("has_audio").notNull().default(false),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  createdAt: timestamptz("created_at").notNull(),
});

export const practiceTurns = pgTable(
  "practice_turns",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    requestId: text("request_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    inputSource: text("input_source").notNull(),
    eventType: text("event_type").notNull(),
    status: text("status").notNull(),
    denialReason: text("denial_reason"),
    resetAt: timestamptz("reset_at"),
    limitWindow: text("limit_window"),
    usageEventId: bigint("usage_event_id", { mode: "number" }),
    latencyMs: integer("latency_ms"),
    correctionSucceeded: boolean("correction_succeeded"),
    ttsSucceeded: boolean("tts_succeeded"),
    errorType: text("error_type"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    completedAt: timestamptz("completed_at"),
  },
  (table) => [unique().on(table.userId, table.idempotencyKey)],
);

export const operationAttempts = pgTable(
  "operation_attempts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    userId: bigint("user_id", { mode: "number" }),
    operation: text("operation").notNull(),
    status: text("status").notNull(),
    errorMessage: text("error_message"),
    details: jsonb("details").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [index("idx_operation_attempts_operation_created").on(table.operation, table.createdAt)],
);

export const practiceReplaySummaries = pgTable("practice_replay_summaries", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }).notNull().unique(),
  requestId: text("request_id").notNull(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  status: text("status").notNull(),
  replyText: text("reply_text"),
  safeFallbackText: text("safe_fallback_text"),
  correctionPayload: jsonb("correction_payload").notNull().default({}),
  ttsDegradationState: text("tts_degradation_state"),
  audioReference: text("audio_reference"),
  timings: jsonb("timings").notNull().default({}),
  metadata: jsonb("metadata").notNull().default({}),
  retainedUntil: timestamptz("retained_until").notNull(),
  createdAt: timestamptz("created_at").notNull(),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const featureFlagVariants = pgTable(
  "feature_flag_variants",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    featureKey: text("feature_key").notNull(),
    variantKey: text("variant_key").notNull(),
    name: text("name").notNull(),
    weight: numeric("weight", { precision: 8, scale: 4 }).notNull().default("0"),
    config: jsonb("config").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.featureKey, table.variantKey)],
);

export const featureFlagOverrides = pgTable(
  "feature_flag_overrides",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    featureKey: text("feature_key").notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    enabled: boolean("enabled").notNull(),
    variantKey: text("variant_key"),
    reason: text("reason").notNull().default(""),
    createdBy: text("created_by"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.featureKey, table.userId)],
);

export const featureAssignments = pgTable(
  "feature_assignments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    featureKey: text("feature_key").notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    enabled: boolean("enabled").notNull(),
    variantKey: text("variant_key"),
    assignmentReason: text("assignment_reason").notNull(),
    bucket: integer("bucket"),
    trackingContext: jsonb("tracking_context").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.featureKey, table.userId)],
);

export const featureExposures = pgTable("feature_exposures", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  featureKey: text("feature_key").notNull(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  assignmentId: bigint("assignment_id", { mode: "number" }),
  enabled: boolean("enabled").notNull(),
  experimentKey: text("experiment_key"),
  variantKey: text("variant_key"),
  requestId: text("request_id"),
  metadata: jsonb("metadata").notNull().default({}),
  exposedAt: timestamptz("exposed_at").notNull(),
});

export const featureFlagStatusHistory = pgTable("feature_flag_status_history", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  featureKey: text("feature_key").notNull(),
  action: text("action").notNull(),
  actor: text("actor"),
  oldState: jsonb("old_state").notNull().default({}),
  newState: jsonb("new_state").notNull().default({}),
  createdAt: timestamptz("created_at").notNull(),
});

export const experiments = pgTable("experiments", {
  key: text("key").primaryKey(),
  featureKey: text("feature_key").notNull(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  status: text("status").notNull().default("draft"),
  eligibilityRules: jsonb("eligibility_rules").notNull().default({}),
  primaryMetricKey: text("primary_metric_key").notNull(),
  primaryEventName: text("primary_event_name"),
  guardrailMetrics: jsonb("guardrail_metrics").notNull().default([]),
  owner: text("owner").notNull().default("product"),
  assignmentSalt: text("assignment_salt").notNull().default("default"),
  startsAt: timestamptz("starts_at"),
  endsAt: timestamptz("ends_at"),
  createdAt: timestamptz("created_at").notNull(),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const experimentVariants = pgTable(
  "experiment_variants",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    experimentKey: text("experiment_key").notNull(),
    variantKey: text("variant_key").notNull(),
    name: text("name").notNull(),
    weight: numeric("weight", { precision: 8, scale: 4 }).notNull(),
    config: jsonb("config").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.experimentKey, table.variantKey)],
);

export const experimentAssignments = pgTable(
  "experiment_assignments",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    experimentKey: text("experiment_key").notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    variantKey: text("variant_key").notNull(),
    assignmentReason: text("assignment_reason").notNull(),
    bucket: integer("bucket"),
    featureAssignmentId: bigint("feature_assignment_id", { mode: "number" }),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.experimentKey, table.userId)],
);

export const experimentExposures = pgTable("experiment_exposures", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  experimentKey: text("experiment_key").notNull(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  variantKey: text("variant_key").notNull(),
  assignmentId: bigint("assignment_id", { mode: "number" }),
  featureExposureId: bigint("feature_exposure_id", { mode: "number" }),
  requestId: text("request_id"),
  metadata: jsonb("metadata").notNull().default({}),
  exposedAt: timestamptz("exposed_at").notNull(),
});

export const experimentStatusHistory = pgTable("experiment_status_history", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  experimentKey: text("experiment_key").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status").notNull(),
  actor: text("actor"),
  reason: text("reason").notNull().default(""),
  createdAt: timestamptz("created_at").notNull(),
});

export const experimentMetrics = pgTable(
  "experiment_metrics",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    experimentKey: text("experiment_key").notNull(),
    metricKey: text("metric_key").notNull(),
    eventName: text("event_name"),
    metricType: text("metric_type").notNull().default("conversion"),
    isPrimary: boolean("is_primary").notNull().default(false),
    direction: text("direction").notNull().default("increase"),
    config: jsonb("config").notNull().default({}),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [unique().on(table.experimentKey, table.metricKey)],
);

export const auditLog = pgTable("audit_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  actor: text("actor"),
  action: text("action").notNull(),
  targetType: text("target_type").notNull(),
  targetKey: text("target_key").notNull(),
  oldValueSummary: jsonb("old_value_summary").notNull().default({}),
  newValueSummary: jsonb("new_value_summary").notNull().default({}),
  source: text("source").notNull().default("admin"),
  requestId: text("request_id"),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  createdAt: timestamptz("created_at").notNull(),
});

export const appConfigMetadata = pgTable("app_config_metadata", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  description: text("description").notNull().default(""),
  groupName: text("group_name").notNull().default("general"),
  valueType: text("value_type").notNull().default("string"),
  validation: jsonb("validation").notNull().default({}),
  defaultValue: text("default_value"),
  defaultSource: text("default_source").notNull().default("code"),
  adminEditable: boolean("admin_editable").notNull().default(true),
  isSecret: boolean("is_secret").notNull().default(false),
  isStaticWiring: boolean("is_static_wiring").notNull().default(false),
  liveUpdateBehavior: text("live_update_behavior").notNull().default("cache_ttl"),
  displayOrder: integer("display_order").notNull().default(1000),
  createdAt: timestamptz("created_at").notNull(),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const retentionPolicies = pgTable("retention_policies", {
  category: text("category").primaryKey(),
  sensitivity: text("sensitivity").notNull(),
  retentionDays: integer("retention_days").notNull(),
  purgeAction: text("purge_action").notNull().default("delete"),
  enabled: boolean("enabled").notNull().default(true),
  updatedAt: timestamptz("updated_at").notNull(),
});

export const retentionRunHistory = pgTable("retention_run_history", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  jobType: text("job_type").notNull(),
  category: text("category").notNull(),
  status: text("status").notNull(),
  startedAt: timestamptz("started_at").notNull(),
  completedAt: timestamptz("completed_at"),
  rowsAffected: bigint("rows_affected", { mode: "number" }).notNull().default(0),
  errorSummary: text("error_summary"),
  policySnapshot: jsonb("policy_snapshot").notNull().default({}),
});

export const analyticsRollups = pgTable(
  "analytics_rollups",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    metricKey: text("metric_key").notNull(),
    windowStart: timestamptz("window_start").notNull(),
    windowEnd: timestamptz("window_end").notNull(),
    dimensions: jsonb("dimensions").notNull().default({}),
    value: numeric("value").notNull().default("0"),
    computedAt: timestamptz("computed_at").notNull(),
    sourceWindowStart: timestamptz("source_window_start"),
    sourceWindowEnd: timestamptz("source_window_end"),
    rebuildStatus: text("rebuild_status").notNull().default("complete"),
    rowsScanned: bigint("rows_scanned", { mode: "number" }).notNull().default(0),
  },
  (table) => [unique().on(table.metricKey, table.windowStart, table.windowEnd, table.dimensions)],
);

export const analyticsRollupRuns = pgTable(
  "analytics_rollup_runs",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    metricKey: text("metric_key").notNull(),
    windowStart: timestamptz("window_start").notNull(),
    windowEnd: timestamptz("window_end").notNull(),
    sourceWindowStart: timestamptz("source_window_start"),
    sourceWindowEnd: timestamptz("source_window_end"),
    status: text("status").notNull(),
    startedAt: timestamptz("started_at").notNull(),
    completedAt: timestamptz("completed_at"),
    rowsScanned: bigint("rows_scanned", { mode: "number" }).notNull().default(0),
    rowsWritten: bigint("rows_written", { mode: "number" }).notNull().default(0),
    errorSummary: text("error_summary"),
  },
  (table) => [unique().on(table.metricKey, table.windowStart, table.windowEnd)],
);

export const sttEvalRuns = pgTable("stt_eval_runs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  status: text("status").notNull(),
  createdAt: timestamptz("created_at").notNull(),
  completedAt: timestamptz("completed_at"),
});

export const sttEvalItems = pgTable("stt_eval_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  runId: bigint("run_id", { mode: "number" }).notNull(),
  provider: text("provider").notNull(),
  model: text("model").notNull(),
  audioFile: text("audio_file").notNull(),
  groundTruth: text("ground_truth").notNull(),
  transcription: text("transcription"),
  rawResponse: jsonb("raw_response"),
  latencyMs: integer("latency_ms"),
  errorMessage: text("error_message"),
  status: text("status").notNull(),
  wer: doublePrecision("wer"),
  cer: doublePrecision("cer"),
  semanticScore: integer("semantic_score"),
});

export const llmLogs = pgTable("llm_logs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }),
  passType: text("pass_type"),
  model: text("model"),
  latencyMs: integer("latency_ms"),
  inputPreview: text("input_preview"),
  outputPreview: text("output_preview"),
  requestId: text("request_id"),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  createdAt: timestamptz("created_at").notNull(),
});

export const sttLogs = pgTable("stt_logs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }),
  model: text("model"),
  audioSize: integer("audio_size"),
  latencyMs: integer("latency_ms"),
  requestId: text("request_id"),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  createdAt: timestamptz("created_at").notNull(),
});

export const ttsLogs = pgTable("tts_logs", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }),
  model: text("model"),
  textLength: integer("text_length"),
  latencyMs: integer("latency_ms"),
  requestId: text("request_id"),
  practiceTurnId: bigint("practice_turn_id", { mode: "number" }),
  createdAt: timestamptz("created_at").notNull(),
});

export const voiceTranscriptMeta = pgTable(
  "voice_transcript_meta",
  {
    chatId: bigint("chat_id", { mode: "number" }).notNull(),
    messageId: bigint("message_id", { mode: "number" }).notNull(),
    userId: bigint("user_id", { mode: "number" }).notNull(),
    transcriptText: text("transcript_text").notNull(),
    voiceFileId: text("voice_file_id").notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [primaryKey({ columns: [table.chatId, table.messageId] })],
);

export const sttReports = pgTable("stt_reports", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  userId: bigint("user_id", { mode: "number" }).notNull(),
  chatId: bigint("chat_id", { mode: "number" }).notNull(),
  messageId: bigint("message_id", { mode: "number" }).notNull(),
  transcriptText: text("transcript_text").notNull(),
  voiceFileId: text("voice_file_id").notNull(),
  createdAt: timestamptz("created_at").notNull(),
});
