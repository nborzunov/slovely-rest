import { describe, expect, it, vi } from "vitest";

import { PaywallError, SubscriptionService } from "../src/subscription-service.js";

describe("SubscriptionService", () => {
  it("treats active future subscriptions as premium", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ count: "1" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.isPremium(42)).resolves.toBe(true);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("FROM subscriptions"), [42]);
  });

  it("counts lifetime billable usage events", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ count: "9" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.getLifetimeBillableUsage(42)).resolves.toBe(9);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("usage_events"), [42]);
  });

  it("allows non-premium users under the free trial limit", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "9" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.assertCanPractice(42)).resolves.toBeUndefined();
  });

  it("blocks non-premium users at the free trial limit", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
      checkoutFallbackUrl: "https://slovely.example/subscribe",
    });
    await expect(service.assertCanPractice(42)).rejects.toBeInstanceOf(PaywallError);
  });

  it("lets premium users bypass the free trial limit", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ count: "1" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.assertCanPractice(42)).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("records billable usage events", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: "99" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.recordBillableUsage(42, "message")).resolves.toBe(99);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO usage_events"), [
      42,
      "message",
    ]);
  });

  it("grants a manual subscription with a stable provider id", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    const expiresAt = new Date("2027-01-01T00:00:00Z");
    await service.grantManualSubscription(42, expiresAt);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO subscriptions"), [
      42,
      "manual",
      "manual-42",
      "active",
      expiresAt,
    ]);
  });

  it("revokes active manual subscriptions", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await service.revokeManualSubscription(42);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("UPDATE subscriptions"), [42]);
  });
});
