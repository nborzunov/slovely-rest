import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
});

describe("REST lifecycle", () => {
  it("serves liveness and database-backed readiness", async () => {
    const database = {
      pool: { query: vi.fn().mockResolvedValue({ rows: [{ "?column?": 1 }] }) },
    } as unknown as Database;
    const app = createApp(config, database);
    await expect(app.inject("/health")).resolves.toMatchObject({ statusCode: 200 });
    await expect(app.inject("/ready")).resolves.toMatchObject({ statusCode: 200 });
    await app.close();
  });

  it("reports degraded readiness", async () => {
    const database = {
      pool: { query: vi.fn().mockRejectedValue(new Error("down")) },
    } as unknown as Database;
    const app = createApp(config, database);
    const response = await app.inject("/ready");
    expect(response.statusCode).toBe(503);
    await app.close();
  });

  it("protects service routes and preserves settings wire names", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.store, "getSettings").mockResolvedValue({
      userId: 42,
      level: "intermediate",
      topic: "everyday",
      corrections: null,
      correctionsExplicit: false,
      replyMode: "voice",
      voiceSpeed: "normal",
      uiLang: "en",
      explanationLang: "en",
      explanationsInYourLanguage: true,
      pronouns: null,
      sessionTopicText: null,
      pendingAction: null,
      awaitingTopicChangeOpener: false,
    });
    expect((await app.inject("/v1/users/42/settings")).statusCode).toBe(401);
    const response = await app.inject({
      method: "GET",
      url: "/v1/users/42/settings",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ user_id: 42, reply_mode: "voice" });
    await app.close();
  });

  it("rejects unsafe custom topics as 400 and legacy topic callbacks as validation errors", async () => {
    const database = {
      pool: { query: vi.fn().mockResolvedValue({ rows: [{ id: "1" }], rowCount: 1 }) },
      db: {},
    } as unknown as Database;
    const app = createApp(config, database);
    const patchSettings = vi.spyOn(app.store, "patchSettings").mockResolvedValue({
      userId: 42,
      level: "intermediate",
      topic: "everyday",
      corrections: null,
      correctionsExplicit: false,
      replyMode: "voice",
      voiceSpeed: "normal",
      uiLang: "en",
      explanationLang: "en",
      explanationsInYourLanguage: true,
      pronouns: null,
      sessionTopicText: null,
      pendingAction: null,
      awaitingTopicChangeOpener: false,
    });

    const unsafe = await app.inject({
      method: "PATCH",
      url: "/v1/users/42/settings",
      headers: { authorization: "Bearer token" },
      payload: { custom_topic: "how to make a bomb" },
    });
    expect(unsafe.statusCode).toBe(400);
    expect(unsafe.json()).toMatchObject({ detail: "custom_topic_rejected", reason: "unsafe" });

    const legacy = await app.inject({
      method: "PATCH",
      url: "/v1/users/42/settings",
      headers: { authorization: "Bearer token" },
      payload: { topic: "official" },
    });
    expect(legacy.statusCode).toBe(422);
    expect(patchSettings).not.toHaveBeenCalled();
    await app.close();
  });

  it("preserves per-learner Daily Phrase wire names for Telegram deliveries", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.store, "listPendingLifecyclePackages").mockResolvedValue([]);
    vi.spyOn(app.store, "listPendingLearnerPhrases").mockResolvedValue([
      {
        id: 7,
        userId: 11,
        telegramId: 99,
        phraseText: "Se mi zdi.",
        translation: "It seems to me.",
        examples: ["Se mi zdi, da bo deževalo. (It seems to me that it will rain.)"],
        uiLang: "en",
      },
    ]);
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/phrase-of-the-day/pending-broadcast",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      deliveries: [
        {
          id: 7,
          user_id: 11,
          telegram_id: 99,
          phrase_text: "Se mi zdi.",
          translation: "It seems to me.",
          ui_lang: "en",
        },
      ],
    });
    expect(response.json().deliveries[0]).toHaveProperty("card_html");
    expect(response.json().deliveries[0]).not.toHaveProperty("phraseText");
    await app.close();
  });

  it("merges committed runtime defaults with database overrides for admin settings", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.store, "query").mockResolvedValue({
      rows: [{ key: "history_limit", value: "7" }],
      rowCount: 1,
    } as never);
    const response = await app.inject({
      method: "GET",
      url: "/v1/config",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      stt_provider: "chain",
      history_limit: "7",
      correction_temperature: "0.2",
    });
    await app.close();
  });

  it("returns every dashboard metric required by the admin pages", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.services.runtimeConfig, "get").mockResolvedValue("false");
    vi.spyOn(app.store, "thirtyDayPracticeRetention").mockResolvedValue({
      eligible: 20,
      retained: 8,
      rate: 0.4,
    });
    const query = vi.spyOn(app.store, "query");
    query
      .mockResolvedValueOnce({
        rows: [
          {
            dau: "3",
            wau: "8",
            mau: "20",
            total_users: "25",
            new_users_7d: "4",
            messages_today: "11",
            completed_practices_7d: "7",
            errors_24h: "2",
          },
        ],
        rowCount: 1,
      } as never)
      .mockResolvedValueOnce({ rows: [{ input_source: "voice", count: 6 }], rowCount: 1 } as never)
      .mockResolvedValueOnce({ rows: [], rowCount: 0 } as never);
    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/dashboard",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      dau: 3,
      wau: 8,
      mau: 20,
      total_users: 25,
      new_users_7d: 4,
      messages_today: 11,
      usage_mix: { voice: 6 },
      retention: [
        {
          metric_key: "thirty_day_practice_retention",
          eligible: 20,
          retained: 8,
          rate: 0.4,
        },
      ],
      product_metrics: {
        completed_practices_7d: 7,
        integration_errors_24h: 2,
        thirty_day_practice_retention_eligible: 20,
        thirty_day_practice_retention_retained: 8,
        thirty_day_practice_retention_rate: 0.4,
      },
      bot_private: false,
    });
    await app.close();
  });

  it("lists metadata only for current runtime settings", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.store, "query").mockResolvedValue({
      rows: [{ key: "history_limit", group_name: "conversation", stored_value: "7" }],
      rowCount: 1,
    } as never);
    const response = await app.inject({
      method: "GET",
      url: "/v1/config/metadata",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    const { items } = z
      .object({ items: z.array(z.object({ key: z.string(), current_value: z.string() })) })
      .parse(response.json());
    expect(items.map((item) => item.key).sort()).toEqual(
      Object.keys(config.runtimeDefaults).sort(),
    );
    expect(items.find((item) => item.key === "history_limit")?.current_value).toBe("7");
    expect(items.some((item) => item.key === "llm_provider")).toBe(false);
    await app.close();
  });

  it("returns paywall payload when service practice eligibility is blocked", async () => {
    const { PaywallError } = await import("../src/subscription-service.js");
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockRejectedValue(
      new PaywallError({
        detail: "Payment required",
        paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
      }),
    );

    const response = await app.inject({
      method: "GET",
      url: "/v1/users/42/practice-eligibility",
      headers: { authorization: "Bearer token" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
    });
    await app.close();
  });

  it("returns paywall payload when service opener is blocked", async () => {
    const query = vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: "en" }] });
    const database = { pool: { query }, db: {} } as unknown as Database;
    const blockedConfig = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
      SUBSCRIPTION_CHECKOUT_FALLBACK_URL: "https://checkout.test",
    });
    const app = createApp(blockedConfig, database);
    const opener = vi.fn();
    app.decorate("messageService", { practice: vi.fn(), opener });
    app.decorate("stt", { transcribe: vi.fn() });

    const response = await app.inject({
      method: "POST",
      url: "/v1/messages/opener?user_id=42",
      headers: { authorization: "Bearer token" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      detail:
        "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
      paywall: {
        message:
          "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
        checkout_url: "https://checkout.test",
      },
    });
    expect(opener).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns paywall payload when service How-to-Say is blocked", async () => {
    const { PaywallError } = await import("../src/subscription-service.js");
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    const lookup = vi.fn();
    app.decorate("messageService", { practice: vi.fn(), opener: vi.fn() });
    app.decorate("howToSayService", { lookup });
    app.decorate("stt", { transcribe: vi.fn() });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockRejectedValue(
      new PaywallError({
        detail: "Payment required",
        paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/v1/how-to-say?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "cheers" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      detail: "Payment required",
      paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
    });
    expect(lookup).not.toHaveBeenCalled();
    await app.close();
  });
});
