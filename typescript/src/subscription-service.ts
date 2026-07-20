import crypto from "node:crypto";

import type { Pool } from "pg";

import { LocaleCatalog } from "./locale-catalog.js";
import type {
  FinalizeOperationAttemptInput,
  OperationAttemptInput,
} from "./tracked-operations.js";

export const FREE_TRIAL_BILLABLE_LIMIT = 10;

export type OperationAttemptWriter = {
  recordOperationAttempt(input: OperationAttemptInput): Promise<void>;
  finalizeOperationAttempt(input: FinalizeOperationAttemptInput): Promise<void>;
};

export type RetentionOfferTrigger = "day_7" | "subscription_cancellation";

export type SubscriptionTerm = "month" | "year";

export type SubscriptionStripeConfig = {
  secretKey: string;
  webhookSecret: string;
  priceId: string;
  yearlyPriceId?: string | undefined;
  successUrl: string;
  cancelUrl: string;
  checkoutFallbackUrl?: string | undefined;
  retentionCouponId?: string | undefined;
  monthlyRenewalPriceLabel?: string | undefined;
  yearlyRenewalPriceLabel?: string | undefined;
};

export type RetentionOfferRecord = {
  id: number;
  userId: number;
  trigger: RetentionOfferTrigger;
  discountPercent: number;
  eligibleUntil: Date;
  exposedAt: Date | null;
  redeemedAt: Date | null;
  providerOfferId: string | null;
  status: "issued" | "exposed" | "redeemed" | "expired";
};

export type PaywallPayload = {
  detail: string;
  paywall: {
    message: string;
    checkout_url: string | null;
    retention_offer?: {
      trigger: RetentionOfferTrigger;
      discount_percent: number;
      eligible_until: string;
      monthly_renewal_price_label: string;
      yearly_renewal_price_label: string;
    };
  };
  request_id?: string;
};

export type PremiumCard = {
  message: string;
  checkoutUrl: string | null;
  retentionOffer?: PaywallPayload["paywall"]["retention_offer"];
};

export const RETENTION_OFFER_DISCOUNT_PERCENT = 20;
export const RETENTION_OFFER_TTL_MS = 72 * 60 * 60 * 1000;

const DEFAULT_MONTHLY_RENEWAL = "€9.99/month";
const DEFAULT_YEARLY_RENEWAL = "€79/year";

export class PaywallError extends Error {
  readonly statusCode = 403;

  constructor(readonly payload: PaywallPayload) {
    super(payload.detail);
    this.name = "PaywallError";
  }
}

type StripeCheckoutSession = {
  id?: string;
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

type RetentionOfferRow = {
  id: string;
  user_id: string;
  trigger: string;
  discount_percent: number;
  eligible_until: Date;
  exposed_at: Date | null;
  redeemed_at: Date | null;
  provider_offer_id: string | null;
  status: string;
};

function mapRetentionOffer(row: RetentionOfferRow): RetentionOfferRecord | null {
  const id = Number(row.id);
  const userId = Number(row.user_id);
  if (!Number.isFinite(id) || !Number.isFinite(userId)) return null;
  if (row.trigger !== "day_7" && row.trigger !== "subscription_cancellation") return null;
  return {
    id,
    userId,
    trigger: row.trigger,
    discountPercent: Number(row.discount_percent),
    eligibleUntil: row.eligible_until,
    exposedAt: row.exposed_at,
    redeemedAt: row.redeemed_at,
    providerOfferId: row.provider_offer_id,
    status: row.status as RetentionOfferRecord["status"],
  };
}

export class SubscriptionService {
  private readonly locales: LocaleCatalog;

  constructor(
    private readonly pool: Pool,
    private readonly stripe: SubscriptionStripeConfig,
    localesDir = "locales",
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => Date = () => new Date(),
    private readonly attempts?: OperationAttemptWriter,
  ) {
    this.locales = new LocaleCatalog(localesDir);
  }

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

  async premiumCard(
    userId: number,
    options?: { retentionOfferTrigger?: RetentionOfferTrigger },
  ): Promise<PremiumCard> {
    if (options?.retentionOfferTrigger) {
      await this.issueRetentionOffer(userId, options.retentionOfferTrigger);
    }
    const payload = await this.buildPaywallPayload(userId);
    return {
      message: payload.paywall.message,
      checkoutUrl: payload.paywall.checkout_url,
      ...(payload.paywall.retention_offer
        ? { retentionOffer: payload.paywall.retention_offer }
        : {}),
    };
  }

  async premiumCardText(userId: number): Promise<string> {
    return this.locales.t(await this.getUiLang(userId), "paywall.message");
  }

  async canReceiveRetentionOffer(userId: number): Promise<boolean> {
    if (await this.isPremium(userId)) return false;
    if (await this.hasRedeemedRetentionOffer(userId)) return false;
    const usage = await this.getLifetimeBillableUsage(userId);
    return usage >= FREE_TRIAL_BILLABLE_LIMIT;
  }

  async issueRetentionOffer(
    userId: number,
    trigger: RetentionOfferTrigger,
  ): Promise<RetentionOfferRecord | null> {
    if (!(await this.canReceiveRetentionOffer(userId))) return null;

    const active = await this.getActiveRetentionOffer(userId);
    if (active) {
      await this.markRetentionOfferExposed(active.id);
      return (await this.getActiveRetentionOffer(userId)) ?? active;
    }

    const eligibleUntil = new Date(this.now().getTime() + RETENTION_OFFER_TTL_MS);
    const result = await this.pool.query<RetentionOfferRow>(
      `INSERT INTO retention_offers (
         user_id, trigger, discount_percent, eligible_until, exposed_at,
         redeemed_at, provider_offer_id, status, created_at, updated_at
       )
       VALUES ($1, $2, $3, $4, NOW(), NULL, $5, 'exposed', NOW(), NOW())
       RETURNING id, user_id, trigger, discount_percent, eligible_until, exposed_at,
                 redeemed_at, provider_offer_id, status`,
      [
        userId,
        trigger,
        RETENTION_OFFER_DISCOUNT_PERCENT,
        eligibleUntil,
        this.stripe.retentionCouponId ?? null,
      ],
    );
    const row = result.rows[0];
    return row ? mapRetentionOffer(row) : null;
  }

  async getActiveRetentionOffer(userId: number): Promise<RetentionOfferRecord | null> {
    const result = await this.pool.query<RetentionOfferRow>(
      `SELECT id, user_id, trigger, discount_percent, eligible_until, exposed_at,
              redeemed_at, provider_offer_id, status
       FROM retention_offers
       WHERE user_id = $1
         AND redeemed_at IS NULL
         AND eligible_until > $2
         AND status IN ('issued', 'exposed')
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId, this.now()],
    );
    const row = result?.rows[0];
    return row ? mapRetentionOffer(row) : null;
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

  async createCheckoutSession(
    userId: number,
    options?: { term?: SubscriptionTerm },
  ): Promise<string | null> {
    const term = options?.term ?? "month";
    const priceId =
      term === "year" ? (this.stripe.yearlyPriceId ?? this.stripe.priceId) : this.stripe.priceId;
    if (!this.stripe.secretKey || !priceId) {
      const fallback = this.stripe.checkoutFallbackUrl ?? null;
      if (fallback) {
        await this.recordCheckoutStarted(userId, {
          fallback: true,
          term,
        });
      } else {
        await this.recordCheckoutFailed(userId, "Subscription checkout is unavailable");
      }
      return fallback;
    }
    const activeOffer = await this.getActiveRetentionOffer(userId);
    const body = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": priceId,
      "line_items[0][quantity]": "1",
      success_url: this.stripe.successUrl,
      cancel_url: this.stripe.cancelUrl,
      client_reference_id: String(userId),
      "metadata[user_id]": String(userId),
      "metadata[subscription_term]": term,
    });
    if (activeOffer) {
      body.set("metadata[retention_offer_id]", String(activeOffer.id));
      const couponId = activeOffer.providerOfferId ?? this.stripe.retentionCouponId;
      if (couponId) {
        body.set("discounts[0][coupon]", couponId);
      }
    }
    const response = await this.fetchImpl("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.stripe.secretKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body,
    });
    if (!response.ok) {
      const fallback = this.stripe.checkoutFallbackUrl ?? null;
      await this.recordCheckoutFailed(
        userId,
        `Stripe checkout session failed (${response.status})`,
      );
      return fallback;
    }
    const session = (await response.json()) as StripeCheckoutSession;
    const checkoutUrl = session.url ?? this.stripe.checkoutFallbackUrl ?? null;
    if (!checkoutUrl) {
      await this.recordCheckoutFailed(userId, "Stripe checkout session returned no URL");
      return null;
    }
    await this.recordCheckoutStarted(userId, {
      term,
      ...(session.id ? { session_id: session.id } : { fallback: !session.url }),
    });
    return checkoutUrl;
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
    if (event.type === "checkout.session.expired") {
      await this.handleCheckoutExpired(event.data.object);
      return;
    }
    if (
      event.type === "customer.subscription.updated" ||
      event.type === "customer.subscription.deleted"
    ) {
      await this.handleSubscriptionChanged(event.data.object);
    }
  }

  private monthlyRenewalLabel(): string {
    return this.stripe.monthlyRenewalPriceLabel ?? DEFAULT_MONTHLY_RENEWAL;
  }

  private yearlyRenewalLabel(): string {
    return this.stripe.yearlyRenewalPriceLabel ?? DEFAULT_YEARLY_RENEWAL;
  }

  private async retentionCardText(userId: number): Promise<string> {
    const template = this.locales.t(
      await this.getUiLang(userId),
      "paywall.retention_offer.message",
    );
    return template
      .replaceAll("{monthly}", this.monthlyRenewalLabel())
      .replaceAll("{yearly}", this.yearlyRenewalLabel());
  }

  private async hasRedeemedRetentionOffer(userId: number): Promise<boolean> {
    const result = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM retention_offers
       WHERE user_id = $1 AND redeemed_at IS NOT NULL`,
      [userId],
    );
    return Number(result.rows[0]?.count ?? 0) > 0;
  }

  private async markRetentionOfferExposed(offerId: number): Promise<void> {
    await this.pool.query(
      `UPDATE retention_offers
       SET status = 'exposed',
           exposed_at = COALESCE(exposed_at, NOW()),
           updated_at = NOW()
       WHERE id = $1 AND redeemed_at IS NULL`,
      [offerId],
    );
  }

  private async markRetentionOfferRedeemed(offerId: number): Promise<void> {
    await this.pool.query(
      `UPDATE retention_offers
       SET status = 'redeemed', redeemed_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND redeemed_at IS NULL`,
      [offerId],
    );
  }

  private async getUiLang(userId: number): Promise<string> {
    const result = await this.pool.query<{ ui_lang: string }>(
      "SELECT ui_lang FROM user_settings WHERE user_id = $1",
      [userId],
    );
    return result?.rows[0]?.ui_lang ?? "en";
  }

  private async buildPaywallPayload(userId: number): Promise<PaywallPayload> {
    const activeOffer = await this.getActiveRetentionOffer(userId);
    if (activeOffer) {
      const message = await this.retentionCardText(userId);
      return {
        detail: message,
        paywall: {
          message,
          checkout_url: await this.createCheckoutSession(userId),
          retention_offer: {
            trigger: activeOffer.trigger,
            discount_percent: activeOffer.discountPercent,
            eligible_until: activeOffer.eligibleUntil.toISOString(),
            monthly_renewal_price_label: this.monthlyRenewalLabel(),
            yearly_renewal_price_label: this.yearlyRenewalLabel(),
          },
        },
      };
    }
    const message = await this.premiumCardText(userId);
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
    const sessionId = typeof object.id === "string" ? object.id : undefined;
    if (!Number.isFinite(userId) || typeof subscriptionId !== "string") return;
    const subscription = await this.fetchStripeSubscription(subscriptionId);
    if (!subscription) return;
    const entitlementActive = subscription.status === "active";
    await this.upsertSubscription({
      userId,
      provider: "stripe",
      providerId: subscription.id,
      status: entitlementActive ? "active" : subscription.status,
      expiresAt: new Date(subscription.current_period_end * 1000),
    });
    const offerId = Number(metadata.retention_offer_id);
    if (Number.isFinite(offerId)) {
      await this.markRetentionOfferRedeemed(offerId);
    }
    if (entitlementActive) {
      await this.finalizeCheckoutAttempt({
        userId,
        status: "success",
        ...(sessionId ? { sessionId } : {}),
        details: { subscription_id: subscription.id },
      });
    }
  }

  private async handleCheckoutExpired(object: Record<string, unknown>): Promise<void> {
    const metadata =
      typeof object.metadata === "object" && object.metadata !== null
        ? (object.metadata as Record<string, unknown>)
        : {};
    const userId = Number(metadata.user_id ?? object.client_reference_id);
    const sessionId = typeof object.id === "string" ? object.id : undefined;
    await this.finalizeCheckoutAttempt({
      ...(Number.isFinite(userId) ? { userId } : {}),
      status: "fail",
      errorMessage: "Checkout session expired or canceled",
      ...(sessionId ? { sessionId } : {}),
    });
  }

  private async recordCheckoutStarted(
    userId: number,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.attempts?.recordOperationAttempt({
      userId,
      operation: "subscription_checkout",
      status: "started",
      details,
    });
  }

  private async recordCheckoutFailed(userId: number, errorMessage: string): Promise<void> {
    await this.attempts?.recordOperationAttempt({
      userId,
      operation: "subscription_checkout",
      status: "fail",
      errorMessage,
    });
  }

  private async finalizeCheckoutAttempt(input: {
    userId?: number;
    status: "success" | "fail";
    sessionId?: string;
    errorMessage?: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.attempts?.finalizeOperationAttempt({
      operation: "subscription_checkout",
      status: input.status,
      ...(input.userId !== undefined ? { userId: input.userId } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      ...(input.details ? { details: input.details } : {}),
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
