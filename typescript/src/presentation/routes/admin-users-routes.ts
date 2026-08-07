import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";

const pageQuery = z.object({
  page: z.coerce.number().int().positive().default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export function registerAdminUsersRoutes(app: FastifyInstance, config: RestConfig): void {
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
}
