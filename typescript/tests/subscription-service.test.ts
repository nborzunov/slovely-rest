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
      .mockResolvedValueOnce({ rows: [] })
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
      .mockResolvedValueOnce({ rows: [] })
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
      .mockResolvedValueOnce({ rows: [] })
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
      .mockResolvedValueOnce({ rows: [] })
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

  it("does not issue a Retention Offer to free learners with remaining Practice Turns", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] }) // isPremium
      .mockResolvedValueOnce({ rows: [{ count: "0" }] }) // hasRedeemed
      .mockResolvedValueOnce({ rows: [{ count: "3" }] }); // usage
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "price_monthly",
      successUrl: "https://ok",
      cancelUrl: "https://cancel",
      monthlyRenewalPriceLabel: "€9.99/month",
      yearlyRenewalPriceLabel: "€79/year",
    });

    await expect(service.issueRetentionOffer(42, "day_7")).resolves.toBeNull();
  });

  it("does not issue a Retention Offer to active subscribers", async () => {
    const query = vi.fn().mockResolvedValueOnce({ rows: [{ count: "1" }] });
    const service = new SubscriptionService({ query } as never, {
      secretKey: "",
      webhookSecret: "",
      priceId: "price_monthly",
      successUrl: "https://ok",
      cancelUrl: "https://cancel",
    });

    await expect(service.issueRetentionOffer(42, "day_7")).resolves.toBeNull();
  });

  it("issues a Day 7 Retention Offer for quota-exhausted learners with 72h eligibility", async () => {
    const now = new Date("2026-07-19T10:00:00Z");
    const eligibleUntil = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] }) // isPremium
      .mockResolvedValueOnce({ rows: [{ count: "0" }] }) // redeemed
      .mockResolvedValueOnce({ rows: [{ count: "10" }] }) // usage
      .mockResolvedValueOnce({ rows: [] }) // getActiveRetentionOffer
      .mockResolvedValueOnce({
        rows: [
          {
            id: "7",
            user_id: "42",
            trigger: "day_7",
            discount_percent: 20,
            eligible_until: eligibleUntil,
            exposed_at: now,
            redeemed_at: null,
            provider_offer_id: "coupon_retention_20",
            status: "exposed",
          },
        ],
      });
    const service = new SubscriptionService(
      { query } as never,
      {
        secretKey: "",
        webhookSecret: "",
        priceId: "price_monthly",
        retentionCouponId: "coupon_retention_20",
        successUrl: "https://ok",
        cancelUrl: "https://cancel",
      },
      "locales",
      fetch,
      () => now,
    );

    const offer = await service.issueRetentionOffer(42, "day_7");
    expect(offer).toEqual({
      id: 7,
      userId: 42,
      trigger: "day_7",
      discountPercent: 20,
      eligibleUntil,
      exposedAt: now,
      redeemedAt: null,
      providerOfferId: "coupon_retention_20",
      status: "exposed",
    });
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO retention_offers"), [
      42,
      "day_7",
      20,
      eligibleUntil,
      "coupon_retention_20",
    ]);
  });

  it("attaches Retention Offer card copy and checkout discount for an active offer", async () => {
    const now = new Date("2026-07-19T10:00:00Z");
    const eligibleUntil = new Date("2026-07-22T10:00:00Z");
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: "https://checkout.stripe.test/session" }),
    });
    const query = vi.fn().mockImplementation(async (sql: string) => {
      if (sql.includes("FROM retention_offers") && sql.includes("redeemed_at IS NULL")) {
        return {
          rows: [
            {
              id: "7",
              user_id: "42",
              trigger: "day_7",
              discount_percent: 20,
              eligible_until: eligibleUntil,
              exposed_at: now,
              redeemed_at: null,
              provider_offer_id: "coupon_retention_20",
              status: "exposed",
            },
          ],
        };
      }
      if (sql.includes("FROM user_settings")) {
        return { rows: [{ ui_lang: "en" }] };
      }
      return { rows: [] };
    });
    const service = new SubscriptionService(
      { query } as never,
      {
        secretKey: "sk_test",
        webhookSecret: "",
        priceId: "price_monthly",
        yearlyPriceId: "price_yearly",
        retentionCouponId: "coupon_retention_20",
        successUrl: "https://ok",
        cancelUrl: "https://cancel",
        monthlyRenewalPriceLabel: "€9.99/month",
        yearlyRenewalPriceLabel: "€79/year",
      },
      "locales",
      fetchImpl,
      () => now,
    );

    const card = await service.premiumCard(42);
    expect(card.message).toBe(
      "✨ Come back with Premium\n\n20% off your first month; then €9.99/month.\nOr 20% off your first year; then €79/year.\nOffer ends in 72 hours.",
    );
    expect(card.checkoutUrl).toBe("https://checkout.stripe.test/session");
    expect(card.retentionOffer).toEqual({
      trigger: "day_7",
      discount_percent: 20,
      eligible_until: eligibleUntil.toISOString(),
      monthly_renewal_price_label: "€9.99/month",
      yearly_renewal_price_label: "€79/year",
    });
    const body = fetchImpl.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("discounts[0][coupon]")).toBe("coupon_retention_20");
    expect(body.get("metadata[retention_offer_id]")).toBe("7");
    expect(body.get("line_items[0][price]")).toBe("price_monthly");
  });

  it("applies the Retention Offer coupon to yearly checkout when requested", async () => {
    const now = new Date("2026-07-19T10:00:00Z");
    const eligibleUntil = new Date("2026-07-22T10:00:00Z");
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ url: "https://checkout.stripe.test/yearly" }),
    });
    const query = vi.fn().mockResolvedValue({
      rows: [
        {
          id: "7",
          user_id: "42",
          trigger: "day_7",
          discount_percent: 20,
          eligible_until: eligibleUntil,
          exposed_at: now,
          redeemed_at: null,
          provider_offer_id: "coupon_retention_20",
          status: "exposed",
        },
      ],
    });
    const service = new SubscriptionService(
      { query } as never,
      {
        secretKey: "sk_test",
        webhookSecret: "",
        priceId: "price_monthly",
        yearlyPriceId: "price_yearly",
        retentionCouponId: "coupon_retention_20",
        successUrl: "https://ok",
        cancelUrl: "https://cancel",
      },
      "locales",
      fetchImpl,
      () => now,
    );

    await expect(service.createCheckoutSession(42, { term: "year" })).resolves.toBe(
      "https://checkout.stripe.test/yearly",
    );
    const body = fetchImpl.mock.calls[0]?.[1]?.body as URLSearchParams;
    expect(body.get("line_items[0][price]")).toBe("price_yearly");
    expect(body.get("discounts[0][coupon]")).toBe("coupon_retention_20");
    expect(body.get("metadata[subscription_term]")).toBe("year");
  });

  it("accepts subscription_cancellation as a Retention Offer trigger without Day-7-only hardcoding", async () => {
    const now = new Date("2026-07-19T10:00:00Z");
    const eligibleUntil = new Date(now.getTime() + 72 * 60 * 60 * 1000);
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({
        rows: [
          {
            id: "9",
            user_id: "42",
            trigger: "subscription_cancellation",
            discount_percent: 20,
            eligible_until: eligibleUntil,
            exposed_at: now,
            redeemed_at: null,
            provider_offer_id: null,
            status: "exposed",
          },
        ],
      });
    const service = new SubscriptionService(
      { query } as never,
      {
        secretKey: "",
        webhookSecret: "",
        priceId: "price_monthly",
        successUrl: "https://ok",
        cancelUrl: "https://cancel",
      },
      "locales",
      fetch,
      () => now,
    );

    const offer = await service.issueRetentionOffer(42, "subscription_cancellation");
    expect(offer?.trigger).toBe("subscription_cancellation");
    expect(query).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO retention_offers"), [
      42,
      "subscription_cancellation",
      20,
      eligibleUntil,
      null,
    ]);
  });
});
