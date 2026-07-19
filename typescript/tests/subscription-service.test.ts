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
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: "en" }] });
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

  it("returns the unified Premium card copy when practice is blocked", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: "en" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
      checkoutFallbackUrl: "https://slovely.example/subscribe",
    });

    const error = await service.assertCanPractice(42).catch((value) => value);
    expect(error).toBeInstanceOf(PaywallError);
    expect(error.payload).toEqual({
      detail:
        "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
      paywall: {
        message:
          "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
        checkout_url: "https://slovely.example/subscribe",
      },
    });
  });

  it("localizes the Premium card for Slovenian interface language", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: "sl" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
      checkoutFallbackUrl: "https://slovely.example/subscribe",
    });

    const error = await service.assertCanPractice(42).catch((value) => value);
    expect(error).toBeInstanceOf(PaywallError);
    expect(error.payload.paywall.message).toBe(
      "✨ Nadaljuj s Premium\n\nPorabil si vseh 10 brezplačnih vaj. Naroči se, da lahko nadaljuješ klepet s Slovely.",
    );
  });

  it("localizes the Premium card for Russian interface language", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: "ru" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
      checkoutFallbackUrl: "https://slovely.example/subscribe",
    });

    const error = await service.assertCanPractice(42).catch((value) => value);
    expect(error).toBeInstanceOf(PaywallError);
    expect(error.payload.paywall.message).toBe(
      "✨ Продолжить с Premium\n\nТы использовал все 10 бесплатных практических ходов. Оформи подписку, чтобы продолжить общение со Slovely.",
    );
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

  it("records How-to-Say as billable usage without touching Practice Turn counters", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ id: "101" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "",
      successUrl: "",
      cancelUrl: "",
    });
    await expect(service.recordBillableUsage(42, "how_to_say")).resolves.toBe(101);
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO usage_events"), [
      42,
      "how_to_say",
    ]);
    expect(query.mock.calls[0]?.[0]).not.toMatch(/practice_turn_count/);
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
