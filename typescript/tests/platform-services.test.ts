import { describe, expect, it, vi } from "vitest";

import {
  AccessControlService,
  FeatureRolloutService,
  RuntimeConfigService,
} from "../src/platform-services.js";

describe("platform services", () => {
  it("reads runtime configuration with fallback", async () => {
    const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) } as never;
    await expect(new RuntimeConfigService(pool).get("missing", "fallback")).resolves.toBe(
      "fallback",
    );
  });

  it("enforces permanent bans", async () => {
    const query = vi
      .fn()
      .mockResolvedValue({ rows: [{ ban_status: "permanent", ban_until: null }] });
    const pool = { query } as never;
    await expect(new AccessControlService(pool).check(42)).resolves.toEqual({
      allowed: false,
      reason: "banned",
    });
    expect(query).toHaveBeenCalledWith(
      "SELECT ban_status, ban_until FROM users WHERE id = $1",
      [42],
    );
  });

  it("uses deterministic rollout buckets", async () => {
    const pool = {
      query: vi.fn().mockResolvedValue({ rows: [{ enabled: true, rollout_percentage: 100 }] }),
    } as never;
    const service = new FeatureRolloutService(pool);
    const first = await service.evaluate(42, "feature");
    const second = await service.evaluate(42, "feature");
    expect(first).toEqual(second);
    expect(first.enabled).toBe(true);
  });
});
