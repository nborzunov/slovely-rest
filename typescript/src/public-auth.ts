import crypto from "node:crypto";

import type { FastifyInstance } from "fastify";
import { SignJWT, jwtVerify } from "jose";
import { z } from "zod";

import { userAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { FREE_TRIAL_BILLABLE_LIMIT } from "./subscription-service.js";

const telegramSchema = z.object({
  id: z.number().int(),
  first_name: z.string().nullable().optional(),
  last_name: z.string().nullable().optional(),
  username: z.string().nullable().optional(),
  photo_url: z.string().nullable().optional(),
  auth_date: z.number().int(),
  hash: z.string(),
});

async function tokens(config: RestConfig, userId: number) {
  const secret = new TextEncoder().encode(config.jwtSecret);
  const access_token = await new SignJWT({ user_id: userId, kind: "access" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime("15m")
    .sign(secret);
  const refresh_token = await new SignJWT({ user_id: userId, kind: "refresh" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .setIssuedAt()
    .setExpirationTime("30d")
    .sign(secret);
  return { access_token, refresh_token, token_type: "bearer" };
}

function verifyTelegram(body: z.infer<typeof telegramSchema>, token: string): boolean {
  if (!token || Date.now() / 1000 - body.auth_date > 86_400) return false;
  const data = Object.entries(body)
    .filter(([key, value]) => key !== "hash" && value !== null && value !== undefined)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("\n");
  const secret = crypto.createHash("sha256").update(token).digest();
  const expected = crypto.createHmac("sha256", secret).update(data).digest("hex");
  return (
    expected.length === body.hash.length &&
    crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(body.hash))
  );
}

export function registerPublicAuthRoutes(app: FastifyInstance, config: RestConfig): void {
  app.post("/v1/auth/telegram", async (request, reply) => {
    const body = telegramSchema.parse(request.body);
    if (!verifyTelegram(body, config.telegramBotToken))
      return reply.status(401).send({ detail: "Unauthorized" });
    const userId = await app.store.getOrCreateIdentity("telegram", String(body.id), {
      ...(body.username ? { username: body.username } : {}),
      ...(body.first_name ? { firstName: body.first_name } : {}),
    });
    return tokens(config, userId);
  });

  app.post("/v1/auth/google", async (request, reply) => {
    const { id_token } = z.object({ id_token: z.string().min(1) }).parse(request.body);
    const response = await fetch(
      `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(id_token)}`,
    );
    if (!response.ok) return reply.status(401).send({ detail: "Invalid Google token" });
    const payload = (await response.json()) as {
      sub?: string;
      aud?: string;
      email?: string;
      given_name?: string;
      name?: string;
    };
    if (!payload.sub || (config.googleClientId && payload.aud !== config.googleClientId)) {
      return reply.status(401).send({ detail: "Invalid Google token" });
    }
    const userId = await app.store.getOrCreateIdentity("google", payload.sub, {
      ...(payload.email ? { username: payload.email } : {}),
      ...(payload.given_name || payload.name
        ? { firstName: payload.given_name ?? payload.name }
        : {}),
    });
    return tokens(config, userId);
  });

  app.post("/v1/auth/refresh", async (request) => {
    const { refresh_token } = z.object({ refresh_token: z.string().min(1) }).parse(request.body);
    const { payload } = await jwtVerify(refresh_token, new TextEncoder().encode(config.jwtSecret), {
      algorithms: ["HS256"],
    });
    if (payload.kind !== "refresh")
      throw Object.assign(new Error("Invalid refresh token"), { statusCode: 401 });
    return tokens(config, Number(payload.user_id ?? payload.sub));
  });

  const userAuth = userAuthenticator(config);
  app.get("/v1/users/me", { preHandler: userAuth }, async (request, reply) => {
    if (request.principal?.kind !== "user")
      return reply.status(401).send({ detail: "Unauthorized" });
    const result = await app.store.query<{
      id: number;
      first_seen_at: Date;
      last_seen_at: Date;
      is_admin: boolean;
    }>("SELECT id,first_seen_at,last_seen_at,is_admin FROM users WHERE id=$1", [
      request.principal.userId,
    ]);
    const user = result.rows[0];
    if (!user) return reply.status(404).send({ detail: "User not found" });
    const providers = await app.store.query<{ provider: string }>(
      "SELECT provider FROM user_identities WHERE user_id=$1 ORDER BY provider",
      [user.id],
    );
    const [isPremium, billableUsage] = await Promise.all([
      app.services.subscriptions.isPremium(user.id),
      app.services.subscriptions.getLifetimeBillableUsage(user.id),
    ]);
    return {
      user_id: user.id,
      created_at: user.first_seen_at,
      last_seen_at: user.last_seen_at,
      is_admin: user.is_admin,
      linked_providers: providers.rows.map((row) => row.provider),
      is_premium: isPremium,
      billable_usage: billableUsage,
      free_trial_limit: FREE_TRIAL_BILLABLE_LIMIT,
    };
  });
  app.get("/v1/users/me/history", { preHandler: userAuth }, async (request, reply) => {
    if (request.principal?.kind !== "user")
      return reply.status(401).send({ detail: "Unauthorized" });
    const { limit } = z
      .object({ limit: z.coerce.number().int().min(1).max(100).default(50) })
      .parse(request.query);
    const rows = await app.store.query(
      "SELECT * FROM chat_turns WHERE user_id=$1 ORDER BY id DESC LIMIT $2",
      [request.principal.userId, limit],
    );
    return { turns: rows.rows.reverse(), next_cursor: null };
  });
}
