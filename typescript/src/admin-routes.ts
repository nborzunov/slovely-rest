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
    const windowDays = 7;
    const reliabilityHours = 24;
    const [pulse, operations, openFailures] = await Promise.all([
      app.store.getOverviewProductPulse(windowDays),
      app.store.getReliabilitySummary(reliabilityHours),
      app.store.countOpenOperationFailures(reliabilityHours),
    ]);
    return {
      window_days: windowDays,
      recently_active_learners: pulse.recentlyActiveLearners,
      practice_turns: pulse.practiceTurns,
      active_subscriptions: pulse.activeSubscriptions,
      new_subscriptions: pulse.newSubscriptions,
      reliability_window_hours: reliabilityHours,
      operations,
      open_failures: openFailures,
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
    const [isPremium, billableUsage, subscriptions, practiceTurns, howToSayQueries, history] =
      await Promise.all([
        app.services.subscriptions.isPremium(user_id),
        app.services.subscriptions.getLifetimeBillableUsage(user_id),
        app.services.subscriptions.listSubscriptions(user_id),
        app.store.listPracticeTurnsForUser(user_id),
        app.store.listHowToSayQueriesForUser(user_id),
        app.store.getHistory(user_id),
      ]);
    return {
      user,
      settings: await app.store.getSettings(user_id),
      practice_turns: practiceTurns,
      how_to_say_queries: howToSayQueries,
      history,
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
              provider: z.enum(["chain", "openai", "gemini", "elevenlabs"]),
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
      "google/gemini-3.1-pro-preview@low",
      "google/gemini-3.1-pro-preview@mid",
      "google/gemini-3.1-pro-preview@high",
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
}
