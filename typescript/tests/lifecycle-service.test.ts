import { describe, expect, it, vi } from "vitest";

import { LifecycleService } from "../src/lifecycle-service.js";
import type { PhraseService } from "../src/phrase-service.js";
import type { FeatureRolloutService } from "../src/platform-services.js";
import type { StorePort } from "../src/store.js";
import { Store } from "../src/store.js";
import type { SubscriptionService } from "../src/subscription-service.js";

describe("LifecycleService", () => {
  it("persists a paired package once for treatment learners and records retention-friendly state", async () => {
    const morning = new Date("2026-03-15T09:00:00Z"); // 10:00 CET
    const recordAssistantTurn = vi.fn();
    const markLifecyclePromptSent = vi.fn();
    const store = {
      listLearnersForLifecycleEvaluation: vi
        .fn()
        .mockResolvedValue([{ userId: 11, telegramId: 99, uiLang: "en" }]),
      getLifecyclePackageForLocalDate: vi.fn().mockResolvedValue(null),
      getLifecycleState: vi.fn().mockResolvedValue({
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: {
          day1: false,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
        lastPracticeAt: new Date("2026-03-14T09:00:00Z"),
      }),
      lastCompletedPracticeAt: vi.fn(),
      getSettings: vi.fn().mockResolvedValue({ learnerMemory: {} }),
      getLearnerPhraseForLocalDate: vi.fn().mockResolvedValue(null),
      getHistory: vi.fn().mockResolvedValue([{ role: "user", content: "Pozdravljeni" }]),
      recordLifecyclePackage: vi.fn().mockResolvedValue({
        id: 5,
        userId: 11,
        localDate: "2026-03-15",
        promptType: "day1",
        packageType: "paired",
        bubbles: [],
        telegramDelivered: false,
      }),
      recordAssistantTurn,
      markLifecyclePromptSent,
      thirtyDayPracticeRetention: vi.fn().mockResolvedValue({
        eligible: 10,
        retained: 4,
        rate: 0.4,
      }),
    } as unknown as StorePort;
    const phrases = {
      selectForLearner: vi.fn().mockResolvedValue({
        id: 9,
        phraseText: "Se mi zdi.",
        translation: "It seems to me.",
        examples: ["Se mi zdi, da bo deževalo. (It seems it will rain.)"],
      }),
      deliverDailyPhrases: vi.fn().mockResolvedValue({
        status: "ok",
        delivered: 0,
        localDate: "2026-03-15",
      }),
    } as unknown as PhraseService;
    const evaluate = vi.fn().mockResolvedValue({ enabled: true, reason: "rollout", bucket: 100 });
    const rollouts = { evaluate } as unknown as FeatureRolloutService;
    const subscriptions = {
      assertCanPractice: vi.fn().mockResolvedValue(undefined),
      premiumCard: vi.fn().mockResolvedValue({ message: "Premium", checkoutUrl: null }),
    } as unknown as SubscriptionService;

    const service = new LifecycleService(store, phrases, rollouts, subscriptions);
    await expect(service.deliverMorningOutreach(morning)).resolves.toEqual({
      status: "ok",
      delivered: 1,
      localDate: "2026-03-15",
    });
    expect(store.recordLifecyclePackage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 11,
        promptType: "day1",
        packageType: "paired",
      }),
    );
    expect(recordAssistantTurn).toHaveBeenCalled();
    expect(markLifecyclePromptSent).toHaveBeenCalledWith(11, "day1");
    expect(evaluate).toHaveBeenCalledWith(11, "lifecycle_messaging");
  });

  it("backfills Daily Phrase delivery for same-day active learners without lifecycle packages", async () => {
    const morning = new Date("2026-08-04T08:05:08.037Z"); // 10:05 CEST
    const store = {
      listLearnersForLifecycleEvaluation: vi
        .fn()
        .mockResolvedValue([{ userId: 705465038, telegramId: 99, uiLang: "en" }]),
      getLifecyclePackageForLocalDate: vi.fn().mockResolvedValue(null),
      getLifecycleState: vi.fn().mockResolvedValue({
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: {
          day1: false,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
        lastPracticeAt: new Date("2026-08-03T23:30:55.276Z"),
      }),
      lastCompletedPracticeAt: vi.fn(),
      recordLifecyclePackage: vi.fn(),
    } as unknown as StorePort;
    const deliverDailyPhrases = vi.fn().mockResolvedValue({
      status: "ok",
      delivered: 1,
      localDate: "2026-08-04",
    });
    const service = new LifecycleService(
      store,
      { deliverDailyPhrases } as unknown as PhraseService,
      {
        evaluate: vi.fn().mockResolvedValue({ enabled: true, reason: "rollout", bucket: 100 }),
      } as never,
      {
        assertCanPractice: vi.fn().mockResolvedValue(undefined),
        premiumCard: vi.fn().mockResolvedValue({ message: "Premium", checkoutUrl: null }),
      } as never,
    );

    await expect(service.deliverMorningOutreach(morning)).resolves.toEqual({
      status: "ok",
      delivered: 1,
      localDate: "2026-08-04",
    });
    expect(store.recordLifecyclePackage).not.toHaveBeenCalled();
    expect(deliverDailyPhrases).toHaveBeenCalledWith(morning);
  });

  it("keeps holdout learners on phrase-only packages", async () => {
    const morning = new Date("2026-03-15T09:00:00Z");
    const store = {
      getLifecyclePackageForLocalDate: vi.fn().mockResolvedValue(null),
      getLifecycleState: vi.fn().mockResolvedValue({
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: {
          day1: false,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
        lastPracticeAt: new Date("2026-03-14T09:00:00Z"),
      }),
      lastCompletedPracticeAt: vi.fn(),
      getSettings: vi.fn().mockResolvedValue({ learnerMemory: {} }),
      getLearnerPhraseForLocalDate: vi.fn().mockResolvedValue(null),
      getHistory: vi.fn().mockResolvedValue([]),
      recordLifecyclePackage: vi.fn().mockResolvedValue({
        id: 6,
        userId: 11,
        localDate: "2026-03-15",
        promptType: "day1",
        packageType: "phrase_only",
        bubbles: [],
        telegramDelivered: false,
      }),
      recordAssistantTurn: vi.fn(),
      markLifecyclePromptSent: vi.fn(),
    } as unknown as StorePort;
    const phrases = {
      selectForLearner: vi.fn().mockResolvedValue({
        id: 10,
        phraseText: "Se mi zdi.",
        translation: "It seems to me.",
        examples: [],
      }),
    } as unknown as PhraseService;
    const service = new LifecycleService(
      store,
      phrases,
      {
        evaluate: vi.fn().mockResolvedValue({ enabled: false, reason: "rollout", bucket: 9500 }),
      } as never,
      {
        assertCanPractice: vi.fn().mockResolvedValue(undefined),
        premiumCard: vi.fn().mockResolvedValue({ message: "Premium", checkoutUrl: null }),
      } as never,
    );
    await expect(service.deliverForLearner(11, "en", "2026-03-15", morning)).resolves.toBe(true);
    expect(store.recordLifecyclePackage).toHaveBeenCalledWith(
      expect.objectContaining({ packageType: "phrase_only", promptType: "day1" }),
    );
  });

  it("adds Premium card with checkout URL for quota-exhausted paired outreach", async () => {
    const morning = new Date("2026-03-15T09:00:00Z");
    const store = {
      getLifecyclePackageForLocalDate: vi.fn().mockResolvedValue(null),
      getLifecycleState: vi.fn().mockResolvedValue({
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: {
          day1: false,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
        lastPracticeAt: new Date("2026-03-14T09:00:00Z"),
      }),
      lastCompletedPracticeAt: vi.fn(),
      getSettings: vi.fn().mockResolvedValue({ learnerMemory: {} }),
      getLearnerPhraseForLocalDate: vi.fn().mockResolvedValue(null),
      getHistory: vi.fn().mockResolvedValue([]),
      recordLifecyclePackage: vi.fn().mockResolvedValue({
        id: 7,
        userId: 11,
        localDate: "2026-03-15",
        promptType: "day1",
        packageType: "paired",
        bubbles: [],
        telegramDelivered: false,
      }),
      recordAssistantTurn: vi.fn(),
      markLifecyclePromptSent: vi.fn(),
    } as unknown as StorePort;
    const premiumCard = vi.fn().mockResolvedValue({
      message: "Continue with Premium",
      checkoutUrl: "https://checkout.example/x",
    });
    const service = new LifecycleService(
      store,
      {
        selectForLearner: vi.fn().mockResolvedValue({
          id: 11,
          phraseText: "Se mi zdi.",
          translation: "It seems to me.",
          examples: [],
        }),
      } as never,
      {
        evaluate: vi.fn().mockResolvedValue({ enabled: true, reason: "rollout", bucket: 100 }),
      } as never,
      {
        assertCanPractice: vi.fn().mockRejectedValue(new Error("paywall")),
        premiumCard,
      } as never,
    );
    await expect(service.deliverForLearner(11, "en", "2026-03-15", morning)).resolves.toBe(true);
    expect(premiumCard).toHaveBeenCalledWith(11);
    expect(store.recordLifecyclePackage).toHaveBeenCalledWith(
      expect.objectContaining({
        bubbles: expect.arrayContaining([
          expect.objectContaining({
            kind: "premium_card",
            text: "Continue with Premium",
            checkout_url: "https://checkout.example/x",
          }),
        ]),
      }),
    );
  });

  it("attaches a Retention Offer card on Day 7 when practice is unavailable", async () => {
    const morning = new Date("2026-03-21T09:00:00Z"); // 10:00 CET, 7 days after practice
    const store = {
      getLifecyclePackageForLocalDate: vi.fn().mockResolvedValue(null),
      getLifecycleState: vi.fn().mockResolvedValue({
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: {
          day1: false,
          day2: false,
          day3: false,
          day7: false,
          day30: false,
        },
        lastPracticeAt: new Date("2026-03-14T09:00:00Z"),
      }),
      lastCompletedPracticeAt: vi.fn(),
      getLearnerPhraseForLocalDate: vi.fn().mockResolvedValue(null),
      getHistory: vi.fn().mockResolvedValue([]),
      getSettings: vi.fn().mockResolvedValue({ learnerMemory: {} }),
      recordLifecyclePackage: vi.fn().mockResolvedValue({
        id: 9,
        userId: 11,
        localDate: "2026-03-21",
        promptType: "day7",
        packageType: "paired",
        bubbles: [],
        telegramDelivered: false,
      }),
      recordAssistantTurn: vi.fn(),
      markLifecyclePromptSent: vi.fn(),
    } as unknown as StorePort;
    const premiumCard = vi.fn().mockResolvedValue({
      message: "Retention offer card",
      checkoutUrl: "https://checkout.test/offer",
      retentionOffer: { trigger: "day_7", discount_percent: 20 },
    });
    const selectForLearner = vi.fn().mockResolvedValue({
      id: 12,
      phraseText: "Začniva znova.",
      translation: "Let's start again.",
      examples: [],
    });
    const service = new LifecycleService(
      store,
      { selectForLearner } as never,
      {
        evaluate: vi.fn().mockResolvedValue({ enabled: true, reason: "rollout", bucket: 100 }),
      } as never,
      {
        assertCanPractice: vi.fn().mockRejectedValue(new Error("paywall")),
        premiumCard,
      } as never,
    );

    await expect(service.deliverForLearner(11, "en", "2026-03-21", morning)).resolves.toBe(true);
    expect(selectForLearner).toHaveBeenCalledWith(
      11,
      "2026-03-21",
      expect.objectContaining({ forceGeneric: true }),
    );
    expect(premiumCard).toHaveBeenCalledWith(11, { retentionOfferTrigger: "day_7" });
    expect(store.recordLifecyclePackage).toHaveBeenCalledWith(
      expect.objectContaining({
        promptType: "day7",
        bubbles: expect.arrayContaining([
          expect.objectContaining({
            kind: "premium_card",
            text: "Retention offer card",
            checkout_url: "https://checkout.test/offer",
          }),
        ]),
      }),
    );
  });
});

describe("thirty-day practice retention plumbing", () => {
  it("maps cohort SQL counts into an operator-facing retention rate", async () => {
    const query = vi.fn().mockResolvedValue({
      rows: [{ eligible: "20", retained: "8" }],
    });
    const result = await Store.prototype.thirtyDayPracticeRetention.call(
      { pool: { query } },
      new Date("2026-07-19T10:00:00Z"),
    );
    expect(result).toEqual({ eligible: 20, retained: 8, rate: 0.4 });
    expect(query).toHaveBeenCalledTimes(1);
  });
});
