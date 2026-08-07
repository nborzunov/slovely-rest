import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";

const pageQuery = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function registerAdminSystemRoutes(app: FastifyInstance, config: RestConfig): void {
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
}
