import crypto from "node:crypto";

import type { Pool } from "pg";

import { SubscriptionService, type OperationAttemptWriter } from "./subscription-service.js";
import type { RestConfig } from "./config.js";

export class RuntimeConfigService {
  constructor(private readonly pool: Pool) {}

  async get(key: string, fallback = ""): Promise<string> {
    const result = await this.pool.query<{ value: string }>(
      "SELECT value FROM app_config WHERE key = $1",
      [key],
    );
    return result.rows[0]?.value ?? fallback;
  }

  async set(key: string, value: string): Promise<void> {
    await this.pool.query(
      `INSERT INTO app_config (key, value, updated_at) VALUES ($1, $2, NOW())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = EXCLUDED.updated_at`,
      [key, value],
    );
  }
}

export class AccessControlService {
  constructor(private readonly pool: Pool) {}

  async check(userId: number): Promise<{ allowed: boolean; reason: "ok" | "banned" }> {
    const result = await this.pool.query<{ ban_status: string; ban_until: Date | null }>(
      "SELECT ban_status, ban_until FROM users WHERE id = $1",
      [userId],
    );
    const user = result.rows[0];
    const banned =
      user?.ban_status === "permanent" ||
      (user?.ban_status === "temporary" && user.ban_until !== null && user.ban_until > new Date());
    return banned ? { allowed: false, reason: "banned" } : { allowed: true, reason: "ok" };
  }
}

export class AnalyticsService {
  constructor(private readonly pool: Pool) {}

  async record(
    eventName: string,
    sourceService: string,
    userId?: number,
    metadata: Record<string, unknown> = {},
  ): Promise<number> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO analytics_events (event_name, source_service, user_id, metadata, occurred_at)
       VALUES ($1, $2, $3, $4::jsonb, NOW()) RETURNING id`,
      [eventName, sourceService, userId ?? null, JSON.stringify(metadata)],
    );
    return Number(result.rows[0]?.id);
  }
}

export class FeatureRolloutService {
  constructor(private readonly pool: Pool) {}

  async evaluate(
    userId: number,
    featureKey: string,
  ): Promise<{ enabled: boolean; reason: string; bucket: number }> {
    const result = await this.pool.query<{ enabled: boolean; rollout_percentage: number }>(
      "SELECT enabled, rollout_percentage FROM feature_flags WHERE key = $1",
      [featureKey],
    );
    const flag = result.rows[0];
    if (!flag?.enabled) return { enabled: false, reason: "disabled", bucket: 0 };
    const digest = crypto.createHash("sha256").update(`${featureKey}:${userId}`).digest();
    const bucket = digest.readUInt32BE(0) % 10_000;
    return {
      enabled: bucket < Number(flag.rollout_percentage) * 100,
      reason: "rollout",
      bucket,
    };
  }
}

export type PlatformServices = {
  runtimeConfig: RuntimeConfigService;
  accessControl: AccessControlService;
  analytics: AnalyticsService;
  rollouts: FeatureRolloutService;
  subscriptions: SubscriptionService;
};

export function createPlatformServices(
  pool: Pool,
  config: RestConfig,
  attempts?: OperationAttemptWriter,
): PlatformServices {
  return {
    runtimeConfig: new RuntimeConfigService(pool),
    accessControl: new AccessControlService(pool),
    analytics: new AnalyticsService(pool),
    rollouts: new FeatureRolloutService(pool),
    subscriptions: new SubscriptionService(
      pool,
      config.stripe,
      "locales",
      fetch,
      () => new Date(),
      attempts,
    ),
  };
}
