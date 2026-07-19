import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { serviceAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { SttEvaluationService } from "./stt-eval.js";

const pageQuery = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function registerAdminRoutes(app: FastifyInstance, config: RestConfig): void {
  const sttEvaluation = new SttEvaluationService(config, app.store);
  const service = serviceAuthenticator(config);
  const admin = async (request: FastifyRequest): Promise<void> => {
    await service(request);
    if (
      request.principal?.kind !== "service" ||
      !["admin", "internal"].includes(request.principal.service)
    ) {
      throw Object.assign(new Error("Admin service identity required"), { statusCode: 403 });
    }
  };

  app.get("/v1/config", { preHandler: admin }, async () => {
    const rows = await app.store.query<{ key: string; value: string }>(
      "SELECT key, value FROM app_config ORDER BY key",
    );
    return {
      ...config.runtimeDefaults,
      ...Object.fromEntries(rows.rows.map((row) => [row.key, row.value])),
    };
  });
  app.put("/v1/config", { preHandler: admin }, async (request, reply) => {
    const { values } = z.object({ values: z.record(z.string(), z.string()) }).parse(request.body);
    for (const [key, value] of Object.entries(values))
      await app.services.runtimeConfig.set(key, value);
    return reply.status(204).send();
  });
  app.get("/v1/config/metadata", { preHandler: admin }, async () => {
    const runtimeDefaults: Record<string, string> = config.runtimeDefaults;
    const keys = Object.keys(runtimeDefaults);
    const rows = await app.store.query<Record<string, unknown> & { key: string }>(
      `SELECT metadata.*, current.value AS stored_value
       FROM app_config_metadata metadata
       LEFT JOIN app_config current ON current.key = metadata.key
       WHERE metadata.key = ANY($1::text[]) AND metadata.admin_editable = TRUE
       ORDER BY metadata.group_name, metadata.display_order, metadata.key`,
      [keys],
    );
    const byKey = new Map(rows.rows.map((row) => [row.key, row]));
    return {
      items: keys.map((key, index) =>
        byKey.has(key)
          ? {
              ...byKey.get(key),
              default_value: runtimeDefaults[key],
              current_value: byKey.get(key)?.stored_value ?? runtimeDefaults[key],
            }
          : {
              key,
              label: key.replaceAll("_", " "),
              description: "Runtime setting",
              group_name: "runtime",
              value_type: "string",
              default_value: runtimeDefaults[key],
              current_value: runtimeDefaults[key],
              admin_editable: true,
              live_update_behavior: "cache_ttl",
              display_order: 1_000 + index,
            },
      ),
    };
  });
  app.get("/v1/admin/runtime", { preHandler: admin }, () => ({
    service: "slovely-rest",
    runtime: "typescript",
    openrouter: { base_url: config.openrouter.baseUrl, models: config.openrouter.models },
    database_pool: { min: config.poolMin, max: config.poolMax },
  }));
  app.get("/v1/admin/dashboard", { preHandler: admin }, async () => {
    const [summary, usage] = await Promise.all([
      app.store.query<{
        dau: string;
        wau: string;
        mau: string;
        total_users: string;
        new_users_7d: string;
        messages_today: string;
        completed_practices_7d: string;
        errors_24h: string;
      }>(
        `SELECT
          (SELECT COUNT(DISTINCT user_id) FROM chat_turns WHERE created_at >= NOW() - INTERVAL '1 day')::text AS dau,
          (SELECT COUNT(DISTINCT user_id) FROM chat_turns WHERE created_at >= NOW() - INTERVAL '7 days')::text AS wau,
          (SELECT COUNT(DISTINCT user_id) FROM chat_turns WHERE created_at >= NOW() - INTERVAL '30 days')::text AS mau,
          (SELECT COUNT(*) FROM users)::text AS total_users,
          (SELECT COUNT(*) FROM users WHERE first_seen_at >= NOW() - INTERVAL '7 days')::text AS new_users_7d,
          (SELECT COUNT(*) FROM chat_turns WHERE created_at >= DATE_TRUNC('day', NOW()))::text AS messages_today,
          (SELECT COUNT(*) FROM practice_turns WHERE status = 'completed' AND created_at >= NOW() - INTERVAL '7 days')::text AS completed_practices_7d,
          (SELECT COUNT(*) FROM integration_errors WHERE created_at >= NOW() - INTERVAL '24 hours' AND error_type <> 'FallbackUsed')::text AS errors_24h`,
      ),
      app.store.query<{ input_source: string; count: number }>(
        `SELECT input_source, COUNT(*)::int AS count FROM chat_turns
         WHERE created_at >= NOW() - INTERVAL '30 days'
         GROUP BY input_source ORDER BY input_source`,
      ),
    ]);
    const row = summary.rows[0];
    const retention = await app.store.thirtyDayPracticeRetention();
    return {
      dau: Number(row?.dau ?? 0),
      wau: Number(row?.wau ?? 0),
      mau: Number(row?.mau ?? 0),
      total_users: Number(row?.total_users ?? 0),
      new_users_7d: Number(row?.new_users_7d ?? 0),
      messages_today: Number(row?.messages_today ?? 0),
      settings_distributions: {},
      usage_mix: Object.fromEntries(usage.rows.map((item) => [item.input_source, item.count])),
      retention: [
        {
          metric_key: "thirty_day_practice_retention",
          eligible: retention.eligible,
          retained: retention.retained,
          rate: retention.rate,
        },
      ],
      product_metrics: {
        completed_practices_7d: Number(row?.completed_practices_7d ?? 0),
        integration_errors_24h: Number(row?.errors_24h ?? 0),
        thirty_day_practice_retention_eligible: retention.eligible,
        thirty_day_practice_retention_retained: retention.retained,
        thirty_day_practice_retention_rate: retention.rate,
      },
      bot_private:
        (await app.services.runtimeConfig.get(
          "bot_private",
          config.runtimeDefaults.bot_private,
        )) === "true",
    };
  });
  app.get("/v1/admin/reliability", { preHandler: admin }, async (request) => {
    const { hours } = z
      .object({ hours: z.coerce.number().int().min(1).max(168).default(24) })
      .parse(request.query);
    return {
      window_hours: hours,
      operations: await app.store.getReliabilitySummary(hours),
    };
  });
  app.get("/v1/admin/reliability/failures", { preHandler: admin }, async (request) => {
    const query = pageQuery
      .extend({
        hours: z.coerce.number().int().min(1).max(168).default(24),
        operation: z.string().trim().min(1),
      })
      .parse(request.query);
    const data = await app.store.listReliabilityFailures(
      query.operation,
      query.hours,
      query.page,
      query.limit,
    );
    return {
      window_hours: query.hours,
      operation: query.operation,
      failures: data.failures,
      total: data.total,
      page: query.page,
      limit: query.limit,
    };
  });
  app.get("/v1/admin/costs", { preHandler: admin }, async (request) => {
    const { days } = z
      .object({ days: z.coerce.number().int().min(1).max(365).default(30) })
      .parse(request.query);
    const periodEnd = new Date();
    const periodStart = new Date(periodEnd.getTime() - days * 86_400_000);
    const [active, usage, successful] = await Promise.all([
      app.store.query<{ count: string }>(
        "SELECT COUNT(DISTINCT user_id)::text AS count FROM chat_turns WHERE created_at >= $1",
        [periodStart],
      ),
      app.store.query<{ users: string; turns: string }>(
        "SELECT COUNT(DISTINCT user_id)::text AS users, COUNT(*)::text AS turns FROM usage_events WHERE occurred_at >= $1",
        [periodStart],
      ),
      app.store.query<{ count: string }>(
        "SELECT COUNT(*)::text AS count FROM practice_turns WHERE created_at >= $1 AND status = 'completed'",
        [periodStart],
      ),
    ]);
    return {
      days,
      period_start: periodStart,
      period_end: periodEnd,
      active_users: Number(active.rows[0]?.count ?? 0),
      billable_users: Number(usage.rows[0]?.users ?? 0),
      billable_turns: Number(usage.rows[0]?.turns ?? 0),
      successful_practice_turns: Number(successful.rows[0]?.count ?? 0),
      currency_totals: {},
      averages: {},
      providers: [],
    };
  });

  app.get("/v1/admin/analytics/events", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM analytics_events ORDER BY occurred_at DESC LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit],
    );
    const count = await app.store.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM analytics_events",
    );
    return { events: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, limit };
  });
  app.get("/v1/admin/audit-log", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM audit_log ORDER BY created_at DESC LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit],
    );
    const count = await app.store.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM audit_log",
    );
    return { entries: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, limit };
  });

  app.get("/v1/admin/feature-flags", { preHandler: admin }, async () => ({
    flags: (
      await app.store.query("SELECT * FROM feature_flags WHERE archived_at IS NULL ORDER BY key")
    ).rows,
  }));
  app.put("/v1/admin/feature-flags/:feature_key", { preHandler: admin }, async (request) => {
    const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
    const body = z.record(z.string(), z.unknown()).parse(request.body);
    const result = await app.store.query(
      `INSERT INTO feature_flags (key, name, description, enabled, rollout_percentage, targeting_rules, owner, assignment_salt)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
       ON CONFLICT (key) DO UPDATE SET name=EXCLUDED.name, description=EXCLUDED.description, enabled=EXCLUDED.enabled,
       rollout_percentage=EXCLUDED.rollout_percentage, targeting_rules=EXCLUDED.targeting_rules, owner=EXCLUDED.owner, updated_at=NOW()
       RETURNING *`,
      [
        feature_key,
        body.name ?? feature_key,
        body.description ?? "",
        body.enabled ?? false,
        body.rollout_percentage ?? 0,
        JSON.stringify(body.targeting_rules ?? {}),
        body.owner ?? "product",
        body.assignment_salt ?? "default",
      ],
    );
    return result.rows[0];
  });
  app.post(
    "/v1/admin/feature-flags/:feature_key/archive",
    { preHandler: admin },
    async (request, reply) => {
      const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
      await app.store.query(
        "UPDATE feature_flags SET archived_at=NOW(), updated_at=NOW() WHERE key=$1",
        [feature_key],
      );
      return reply.status(204).send();
    },
  );
  app.get(
    "/v1/admin/feature-flags/:feature_key/overrides",
    { preHandler: admin },
    async (request) => {
      const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
      return {
        overrides: (
          await app.store.query(
            "SELECT * FROM feature_flag_overrides WHERE feature_key=$1 ORDER BY user_id",
            [feature_key],
          )
        ).rows,
      };
    },
  );

  app.get("/v1/admin/experiments", { preHandler: admin }, async () => ({
    experiments: (await app.store.query("SELECT * FROM experiments ORDER BY created_at DESC")).rows,
  }));
  app.get(
    "/v1/admin/experiments/:experiment_key/variants",
    { preHandler: admin },
    async (request) => {
      const { experiment_key } = z.object({ experiment_key: z.string() }).parse(request.params);
      return {
        variants: (
          await app.store.query(
            "SELECT * FROM experiment_variants WHERE experiment_key=$1 ORDER BY id",
            [experiment_key],
          )
        ).rows,
      };
    },
  );
  app.get(
    "/v1/admin/experiments/:experiment_key/report",
    { preHandler: admin },
    async (request) => {
      const { experiment_key } = z.object({ experiment_key: z.string() }).parse(request.params);
      return {
        variants: (
          await app.store.query(
            "SELECT variant_key, COUNT(*)::int AS exposures FROM experiment_exposures WHERE experiment_key=$1 GROUP BY variant_key ORDER BY variant_key",
            [experiment_key],
          )
        ).rows,
      };
    },
  );

  app.get("/v1/admin/users", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM users ORDER BY last_seen_at DESC LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit],
    );
    const count = await app.store.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM users",
    );
    return { users: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, limit };
  });
  app.get("/v1/admin/users/:user_id", { preHandler: admin }, async (request, reply) => {
    const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.params);
    const user = (await app.store.query("SELECT * FROM users WHERE id=$1", [user_id])).rows[0];
    if (!user) return reply.status(404).send({ detail: "User not found" });
    const [isPremium, billableUsage, subscriptions] = await Promise.all([
      app.services.subscriptions.isPremium(user_id),
      app.services.subscriptions.getLifetimeBillableUsage(user_id),
      app.services.subscriptions.listSubscriptions(user_id),
    ]);
    return {
      user,
      settings: await app.store.getSettings(user_id),
      history: await app.store.getHistory(user_id),
      is_premium: isPremium,
      billable_usage: billableUsage,
      subscriptions: subscriptions.map((subscription) => ({
        id: subscription.id,
        user_id: subscription.user_id,
        provider: subscription.provider,
        provider_id: subscription.provider_id,
        status: subscription.status,
        expires_at: subscription.expires_at.toISOString(),
        created_at: subscription.created_at.toISOString(),
        updated_at: subscription.updated_at.toISOString(),
      })),
    };
  });
  app.post("/v1/admin/users/:user_id/ban", { preHandler: admin }, async (request, reply) => {
    const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.params);
    const body = z
      .object({
        ban_type: z.enum(["temporary", "permanent"]),
        ban_hours: z.number().positive().default(24),
      })
      .parse(request.body);
    await app.store.query(
      "UPDATE users SET ban_status=$2, ban_until=CASE WHEN $2='temporary' THEN NOW()+($3||' hours')::interval ELSE NULL END WHERE id=$1",
      [user_id, body.ban_type, body.ban_hours],
    );
    return reply.status(204).send();
  });
  app.post("/v1/admin/users/:user_id/unban", { preHandler: admin }, async (request, reply) => {
    const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.params);
    await app.store.query("UPDATE users SET ban_status='none', ban_until=NULL WHERE id=$1", [
      user_id,
    ]);
    return reply.status(204).send();
  });

  app.post(
    "/v1/admin/users/:user_id/subscription",
    { preHandler: admin },
    async (request, reply) => {
      const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.params);
      const user = (await app.store.query("SELECT id FROM users WHERE id=$1", [user_id])).rows[0];
      if (!user) return reply.status(404).send({ detail: "User not found" });
      const body = z
        .object({
          duration_days: z.number().int().min(1).max(3650).default(365),
        })
        .parse(request.body ?? {});
      const expiresAt = new Date(Date.now() + body.duration_days * 86_400_000);
      await app.services.subscriptions.grantManualSubscription(user_id, expiresAt);
      return reply.status(204).send();
    },
  );

  app.post(
    "/v1/admin/users/:user_id/subscription/revoke",
    { preHandler: admin },
    async (request, reply) => {
      const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.params);
      const user = (await app.store.query("SELECT id FROM users WHERE id=$1", [user_id])).rows[0];
      if (!user) return reply.status(404).send({ detail: "User not found" });
      await app.services.subscriptions.revokeManualSubscription(user_id);
      return reply.status(204).send();
    },
  );

  app.get("/v1/admin/integration-errors", { preHandler: admin }, async (request) => {
    const { page, limit, days, step } = pageQuery
      .extend({
        days: z.coerce.number().int().min(1).max(7).default(7),
        step: z.string().trim().default(""),
      })
      .parse(request.query);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await app.store.query(
      `SELECT * FROM integration_errors
       WHERE created_at >= $1 AND ($2 = '' OR step = $2) AND error_type <> 'FallbackUsed'
       ORDER BY created_at DESC LIMIT $3 OFFSET $4`,
      [since, step, limit, (page - 1) * limit],
    );
    const [count, stepTotals, groupedStats, fallbackWarnings] = await Promise.all([
      app.store.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM integration_errors
         WHERE created_at >= $1 AND ($2 = '' OR step = $2) AND error_type <> 'FallbackUsed'`,
        [since, step],
      ),
      app.store.query(
        `SELECT step, COUNT(*)::int AS count FROM integration_errors
         WHERE created_at >= $1 AND error_type <> 'FallbackUsed'
         GROUP BY step ORDER BY count DESC, step ASC`,
        [since],
      ),
      app.store.query(
        `SELECT step, provider, error_type, COUNT(*)::int AS count FROM integration_errors
         WHERE created_at >= $1 AND error_type <> 'FallbackUsed'
         GROUP BY step, provider, error_type ORDER BY count DESC, step ASC, provider ASC`,
        [since],
      ),
      app.store.query(
        `SELECT user_id, step, provider, error_type, error_message, details, created_at
         FROM integration_errors WHERE created_at >= $1 AND error_type = 'FallbackUsed'
         ORDER BY created_at DESC LIMIT 25`,
        [since],
      ),
    ]);
    return {
      errors: rows.rows,
      total: Number(count.rows[0]?.count ?? 0),
      step_totals: stepTotals.rows,
      grouped_stats: groupedStats.rows,
      fallback_warnings: fallbackWarnings.rows,
      architecture_health: {},
    };
  });
  app.get("/v1/admin/stt-reports", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM stt_reports ORDER BY created_at DESC LIMIT $1 OFFSET $2",
      [limit, (page - 1) * limit],
    );
    return { reports: rows.rows, total: rows.rowCount ?? rows.rows.length, page, limit };
  });
  app.get("/v1/admin/daily-phrases", { preHandler: admin }, async () => ({
    phrases: (
      await app.store.query("SELECT * FROM phrase_of_the_day ORDER BY date_sent DESC, id DESC")
    ).rows,
  }));
  /** @deprecated Prefer GET /v1/admin/daily-phrases */
  app.get("/v1/admin/phrase-of-the-day", { preHandler: admin }, async () => ({
    phrases: (
      await app.store.query("SELECT * FROM phrase_of_the_day ORDER BY date_sent DESC, id DESC")
    ).rows,
  }));
  app.post("/v1/admin/outreach/trigger", { preHandler: admin }, async (request) => {
    const query = z.object({ force: z.coerce.boolean().optional() }).parse(request.query ?? {});
    if (query.force === true) {
      if (!app.phraseService) {
        throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
      }
      return app.phraseService.deliverDailyPhrases(new Date(), { force: true });
    }
    if (app.lifecycleService) {
      return app.lifecycleService.deliverMorningOutreach(new Date());
    }
    if (!app.phraseService) {
      throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
    }
    return app.phraseService.deliverDailyPhrases(new Date());
  });
  /** @deprecated Prefer POST /v1/admin/outreach/trigger */
  app.post("/v1/admin/phrase-of-the-day/trigger", { preHandler: admin }, async (request) => {
    const query = z.object({ force: z.coerce.boolean().optional() }).parse(request.query ?? {});
    if (query.force === true) {
      if (!app.phraseService) {
        throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
      }
      return app.phraseService.deliverDailyPhrases(new Date(), { force: true });
    }
    if (app.lifecycleService) {
      return app.lifecycleService.deliverMorningOutreach(new Date());
    }
    if (!app.phraseService) {
      throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
    }
    return app.phraseService.deliverDailyPhrases(new Date());
  });
  app.post(
    "/v1/admin/stt-reports/:report_id/process",
    { preHandler: admin },
    async (request, reply) => {
      const { report_id } = z.object({ report_id: z.coerce.number().int() }).parse(request.params);
      await app.store.query("UPDATE stt_reports SET status='processed' WHERE id=$1", [report_id]);
      return reply.status(204).send();
    },
  );
  app.get("/v1/admin/stt-eval/runs", { preHandler: admin }, async (request) => {
    const { page, limit } = pageQuery.parse(request.query);
    const rows = await app.store.query(
      `SELECT r.*, COUNT(i.id)::int AS total_samples,
       COUNT(i.id) FILTER (WHERE i.status='success')::int AS success_count
       FROM stt_eval_runs r LEFT JOIN stt_eval_items i ON i.run_id=r.id
       GROUP BY r.id ORDER BY r.created_at DESC LIMIT $1 OFFSET $2`,
      [limit, (page - 1) * limit],
    );
    const count = await app.store.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM stt_eval_runs",
    );
    return { runs: rows.rows, total: Number(count.rows[0]?.count ?? 0), page, limit };
  });
  app.get("/v1/admin/stt-eval/runs/:run_id", { preHandler: admin }, async (request) => {
    const { run_id } = z.object({ run_id: z.coerce.number().int() }).parse(request.params);
    const run = await app.store.query("SELECT * FROM stt_eval_runs WHERE id=$1", [run_id]);
    if (!run.rows[0])
      throw Object.assign(new Error("STT evaluation run not found"), { statusCode: 404 });
    return {
      ...run.rows[0],
      models: (
        await app.store.query(
          `SELECT provider, model, COUNT(*)::int AS total_samples,
           COUNT(*) FILTER (WHERE status='success')::int AS success_count,
           AVG(wer) AS avg_wer, AVG(cer) AS avg_cer, AVG(semantic_score) AS avg_semantic_score,
           AVG(latency_ms) AS avg_latency_ms
           FROM stt_eval_items WHERE run_id=$1 GROUP BY provider,model ORDER BY provider,model`,
          [run_id],
        )
      ).rows,
    };
  });
  app.get(
    "/v1/admin/stt-eval/runs/:run_id/model/:provider_name/:model_name",
    { preHandler: admin },
    async (request) => {
      const params = z
        .object({
          run_id: z.coerce.number().int(),
          provider_name: z.string(),
          model_name: z.string(),
        })
        .parse(request.params);
      return {
        items: (
          await app.store.query(
            "SELECT * FROM stt_eval_items WHERE run_id=$1 AND provider=$2 AND model=$3 ORDER BY id",
            [params.run_id, params.provider_name, params.model_name],
          )
        ).rows,
      };
    },
  );
  app.get("/v1/admin/stt-eval/latest", { preHandler: admin }, async () => ({
    latest_evals: Object.fromEntries(
      (
        await app.store.query<{
          provider: string;
          model: string;
          run_id: number;
          avg_wer: number | null;
          avg_cer: number | null;
          avg_semantic_score: number | null;
          avg_latency_ms: number | null;
          total_samples: number;
        }>(
          `SELECT provider,model,run_id,AVG(wer) AS avg_wer,AVG(cer) AS avg_cer,
           AVG(semantic_score) AS avg_semantic_score,AVG(latency_ms) AS avg_latency_ms,
           COUNT(*)::int AS total_samples FROM stt_eval_items
           WHERE run_id IN (SELECT MAX(run_id) FROM stt_eval_items GROUP BY provider,model)
           GROUP BY provider,model,run_id ORDER BY provider,model`,
        )
      ).rows.map((row) => [`${row.provider}/${row.model}`, row]),
    ),
  }));
  app.post("/v1/admin/stt-eval/run", { preHandler: admin }, async (request) => {
    const { models } = z
      .object({
        models: z
          .array(
            z.object({
              provider: z.enum(["chain", "openai", "gemini", "elevenlabs", "deepgram"]),
              model: z.string().min(1),
            }),
          )
          .min(1),
      })
      .parse(request.body);
    const runId = await sttEvaluation.createRun(models);
    return { status: "running", run_id: runId };
  });
  app.post("/v1/admin/stt-eval/items/:item_id/retest", { preHandler: admin }, async (request) => {
    const { item_id } = z
      .object({ item_id: z.coerce.number().int().positive() })
      .parse(request.params);
    await sttEvaluation.retest(item_id);
    return { status: "completed", item_id };
  });
  app.get("/v1/admin/stt-eval/gemini-models", { preHandler: admin }, () => ({
    models: [
      "gemini-3.1-pro-preview@low",
      "gemini-3.1-pro-preview@mid",
      "gemini-3.1-pro-preview@high",
    ],
  }));
  app.get(
    "/v1/admin/stt-eval/history/:provider_name/:model_name",
    { preHandler: admin },
    async (request) => {
      const params = z
        .object({ provider_name: z.string(), model_name: z.string() })
        .parse(request.params);
      return {
        history: (
          await app.store.query(
            "SELECT run_id,AVG(wer) AS wer,AVG(cer) AS cer,AVG(latency_ms) AS latency_ms FROM stt_eval_items WHERE provider=$1 AND model=$2 GROUP BY run_id ORDER BY run_id DESC",
            [params.provider_name, params.model_name],
          )
        ).rows,
      };
    },
  );
  app.put(
    "/v1/admin/feature-flags/:feature_key/overrides",
    { preHandler: admin },
    async (request) => {
      const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
      const body = z
        .object({
          user_id: z.number().int(),
          enabled: z.boolean(),
          variant_key: z.string().nullable().optional(),
          reason: z.string().default(""),
        })
        .parse(request.body);
      return (
        await app.store.query(
          `INSERT INTO feature_flag_overrides (feature_key,user_id,enabled,variant_key,reason,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,NOW(),NOW()) ON CONFLICT(feature_key,user_id) DO UPDATE SET
       enabled=EXCLUDED.enabled,variant_key=EXCLUDED.variant_key,reason=EXCLUDED.reason,updated_at=NOW() RETURNING *`,
          [feature_key, body.user_id, body.enabled, body.variant_key ?? null, body.reason],
        )
      ).rows[0];
    },
  );
  app.put("/v1/admin/experiments/:experiment_key", { preHandler: admin }, async (request) => {
    const { experiment_key } = z.object({ experiment_key: z.string() }).parse(request.params);
    const body = z.record(z.string(), z.unknown()).parse(request.body);
    return (
      await app.store.query(
        `INSERT INTO experiments (key,feature_key,name,description,status,primary_metric_key,owner,assignment_salt,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NOW(),NOW()) ON CONFLICT(key) DO UPDATE SET name=EXCLUDED.name,
       description=EXCLUDED.description,status=EXCLUDED.status,updated_at=NOW() RETURNING *`,
        [
          experiment_key,
          body.feature_key ?? "",
          body.name ?? experiment_key,
          body.description ?? "",
          body.status ?? "draft",
          body.primary_metric_key ?? "conversion",
          body.owner ?? "product",
          body.assignment_salt ?? "default",
        ],
      )
    ).rows[0];
  });
  app.put(
    "/v1/admin/experiments/:experiment_key/variants/:variant_key",
    { preHandler: admin },
    async (request) => {
      const params = z
        .object({ experiment_key: z.string(), variant_key: z.string() })
        .parse(request.params);
      const body = z.record(z.string(), z.unknown()).parse(request.body);
      return (
        await app.store.query(
          `INSERT INTO experiment_variants (experiment_key,variant_key,name,weight,config,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,NOW(),NOW()) ON CONFLICT(experiment_key,variant_key) DO UPDATE SET
       name=EXCLUDED.name,weight=EXCLUDED.weight,config=EXCLUDED.config,updated_at=NOW() RETURNING *`,
          [
            params.experiment_key,
            params.variant_key,
            body.name ?? params.variant_key,
            body.weight ?? 0,
            JSON.stringify(body.config ?? {}),
          ],
        )
      ).rows[0];
    },
  );
}
