import crypto from "node:crypto";

import type { Pool } from "pg";

export const FREE_TRIAL_BILLABLE_LIMIT = 10;

export type SubscriptionStripeConfig = {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  successUrl: string;
  cancelUrl: string;
  checkoutFallbackUrl?: string | undefined;
};

export type PaywallPayload = {
  detail: string;
  paywall: {
    message: string;
    checkout_url: string | null;
  };
  request_id?: string;
};

export class PaywallError extends Error {
  readonly statusCode = 403;

  constructor(readonly payload: PaywallPayload) {
    super(payload.detail);
    this.name = "PaywallError";
  }
}

type StripeCheckoutSession = {
  url?: string | null;
};

type StripeSubscription = {
  id: string;
  status: string;
  current_period_end: number;
};

type StripeWebhookEvent = {
  type: string;
  data: {
    object: Record<string, unknown>;
  };
};

const PREMIUM_CARD_BY_LANG: Record<string, string> = {
  en: "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
  sl: "✨ Nadaljuj s Premium\n\nPorabil si vseh 10 brezplačnih vaj. Naroči se, da lahko nadaljuješ klepet s Slovely.",
  ru: "✨ Продолжить с Premium\n\nТы использовал все 10 бесплатных практических ходов. Оформи подписку, чтобы продолжить общение со Slovely.",
};

function premiumCardMessage(uiLang: string): string {
  return PREMIUM_CARD_BY_LANG[uiLang] ?? PREMIUM_CARD_BY_LANG.en!;
}

export class SubscriptionService {
  constructor(
    private readonly pool: Pool,
    private readonly stripe: SubscriptionStripeConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async isPremium(userId: number): Promise<boolean> {
    const result = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM subscriptions
       WHERE user_id = $1
         AND status = 'active'
         AND expires_at > NOW()`,
      [userId],
    );
    return Number(result.rows[0]?.count ?? 0) > 0;
  }

  async getLifetimeBillableUsage(userId: number): Promise<number> {
    const result = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM usage_events
       WHERE user_id = $1
         AND event_type IN ('message', 'voice_message', 'how_to_say')`,
      [userId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async assertCanPractice(userId: number): Promise<void> {
    if (await this.isPremium(userId)) return;
    const usage = await this.getLifetimeBillableUsage(userId);
    if (usage < FREE_TRIAL_BILLABLE_LIMIT) return;
    throw new PaywallError(await this.buildPaywallPayload(userId));
  }

  async premiumCardText(userId: number): Promise<string> {
    return premiumCardMessage(await this.getUiLang(userId));
  }

  async recordBillableUsage(
    userId: number,
    eventType: "message" | "voice_message" | "how_to_say",
  ): Promise<number> {
    const result = await this.pool.query<{ id: string }>(
      `INSERT INTO usage_events (user_id, event_type, occurred_at)
       VALUES ($1, $2, NOW())
       RETURNING id`,
      [userId, eventType],
    );
    return Number(result.rows[0]?.id);
  }

  async upsertSubscription(input: {
    userId: number;
    provider: "stripe" | "apple" | "google" | "manual";
    providerId: string;
    status: string;
    expiresAt: Date;
  }): Promise<void> {
    await this.pool.query(
      `INSERT INTO subscriptions (user_id, provider, provider_id, status, expires_at, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, NOW(), NOW())
       ON CONFLICT (provider, provider_id) DO UPDATE
       SET user_id = EXCLUDED.user_id,
           status = EXCLUDED.status,
           expires_at = EXCLUDED.expires_at,
           updated_at = NOW()`,
      [input.userId, input.provider, input.providerId, input.status, input.expiresAt],
    );
  }

  async listSubscriptions(userId: number): Promise<
    Array<{
      id: number;
      user_id: number;
      provider: string;
      provider_id: string;
      status: string;
      expires_at: Date;
      created_at: Date;
      updated_at: Date;
    }>
  > {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      provider: string;
      provider_id: string;
      status: string;
      expires_at: Date;
      created_at: Date;
      updated_at: Date;
    }>(
      `SELECT id, user_id, provider, provider_id, status, expires_at, created_at, updated_at
       FROM subscriptions
       WHERE user_id = $1
       ORDER BY expires_at DESC`,
      [userId],
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      user_id: Number(row.user_id),
      provider: row.provider,
      provider_id: row.provider_id,
      status: row.status,
      expires_at: row.expires_at,
      created_at: row.created_at,
      updated_at: row.updated_at,
    }));
  }

  async grantManualSubscription(userId: number, expiresAt: Date): Promise<void> {
    await this.upsertSubscription({
      userId,
      provider: "manual",
      providerId: `manual-${userId}`,
      status: "active",
      expiresAt,
    });
  }

  async revokeManualSubscription(userId: number): Promise<void> {
    await this.pool.query(
      `UPDATE subscriptions
       SET status = 'canceled', expires_at = NOW(), updated_at = NOW()
       WHERE user_id = $1 AND provider = 'manual' AND status = 'active'`,
      [userId],
    );
  }

  async createCheckoutSession(userId: number): Promise<string | null> {
    if (!this.stripe.secretKey || !this.stripe.priceId) {
      return this.stripe.checkoutFallbackUrl ?? null;
    }
    const body = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": this.stripe.priceId,
      "line_items[0][quantity]": "1",
      success_url: this.stripe.successUrl,
      cancel_url: this.stripe.cancelUrl,
      client_reference_id: String(userId),
      "metadata[user_id]": String(userId),
    });
    const response = await this.fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.stripe.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!response.ok) return this.stripe.checkoutFallbackUrl ?? null;
    const session = (await response.json()) as StripeCheckoutSession;
    return session.url ?? this.stripe.checkoutFallbackUrl ?? null;
  }

  verifyStripeWebhookSignature(payload: string, signatureHeader: string): boolean {
    if (!this.stripe.webhookSecret) return false;
    const parts = Object.fromEntries(
      signatureHeader.split(",").map((part) => {
        const [key, value] = part.split("=");
        return [key, value];
      }),
    ) as Record<string, string | undefined>;
    const timestamp = parts.t;
    const signature = parts.v1;
    if (!timestamp || !signature) return false;
    const signedPayload = `${timestamp}.${payload}`;
    const expected = crypto
      .createHmac("sha256", this.stripe.webhookSecret)
      .update(signedPayload, "utf8")
      .digest("hex");
    const expectedBuffer = Buffer.from(expected, "hex");
    const signatureBuffer = Buffer.from(signature, "hex");
    if (expectedBuffer.length !== signatureBuffer.length) return false;
    return crypto.timingSafeEqual(expectedBuffer, signatureBuffer);
  }

  async handleStripeWebhook(payload: string, signatureHeader: string): Promise<void> {
    if (!this.verifyStripeWebhookSignature(payload, signatureHeader)) {
      throw Object.assign(new Error("Invalid Stripe webhook signature"), { statusCode: 400 });
    }
    const event = JSON.parse(payload) as StripeWebhookEvent;
    if (event.type === "checkout.session.completed") {
      await this.handleCheckoutCompleted(event.data.object);
      return;
    }
    if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await this.handleSubscriptionChanged(event.data.object);
    }
  }

  private async getUiLang(userId: number): Promise<string> {
    const result = await this.pool.query<{ ui_lang: string }>(
      "SELECT ui_lang FROM user_settings WHERE user_id = $1",
      [userId],
    );
    return result.rows[0]?.ui_lang ?? "en";
  }

  private async buildPaywallPayload(userId: number): Promise<PaywallPayload> {
    const message = premiumCardMessage(await this.getUiLang(userId));
    return {
      detail: message,
      paywall: {
        message,
        checkout_url: await this.createCheckoutSession(userId),
      },
    };
  }

  private async handleCheckoutCompleted(object: Record<string, unknown>): Promise<void> {
    const metadata =
      typeof object.metadata === "object" && object.metadata !== null
        ? (object.metadata as Record<string, unknown>)
        : {};
    const userId = Number(metadata.user_id ?? object.client_reference_id);
    const subscriptionId = object.subscription;
    if (!Number.isFinite(userId) || typeof subscriptionId !== "string") return;
    const subscription = await this.fetchStripeSubscription(subscriptionId);
    if (!subscription) return;
    await this.upsertSubscription({
      userId,
      provider: "stripe",
      providerId: subscription.id,
      status: subscription.status === "active" ? "active" : subscription.status,
      expiresAt: new Date(subscription.current_period_end * 1000),
    });
  }

  private async handleSubscriptionChanged(object: Record<string, unknown>): Promise<void> {
    const subscriptionId = object.id;
    if (typeof subscriptionId !== "string") return;
    const userId = Number((object.metadata as Record<string, unknown> | undefined)?.user_id ?? NaN);
    const existing = await this.pool.query<{ user_id: string }>(
      "SELECT user_id::text FROM subscriptions WHERE provider = 'stripe' AND provider_id = $1 LIMIT 1",
      [subscriptionId],
    );
    const resolvedUserId = Number.isFinite(userId)
      ? userId
      : Number(existing.rows[0]?.user_id ?? NaN);
    if (!Number.isFinite(resolvedUserId)) return;
    const currentPeriodEnd = Number(object.current_period_end);
    const status = typeof object.status === "string" ? object.status : "canceled";
    await this.upsertSubscription({
      userId: resolvedUserId,
      provider: "stripe",
      providerId: subscriptionId,
      status: status === "active" ? "active" : status,
      expiresAt: Number.isFinite(currentPeriodEnd) ? new Date(currentPeriodEnd * 1000) : new Date(),
    });
  }

  private async fetchStripeSubscription(
    subscriptionId: string,
  ): Promise<StripeSubscription | null> {
    if (!this.stripe.secretKey) return null;
    const response = await this.fetchImpl(
      `https://api.stripe.com/v1/subscriptions/${subscriptionId}`,
      {
        headers: { Authorization: `Bearer ${this.stripe.secretKey}` },
      },
    );
    if (!response.ok) return null;
    return (await response.json()) as StripeSubscription;
  }
}
