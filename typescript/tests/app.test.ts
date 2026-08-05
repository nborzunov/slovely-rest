import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import { createInMemoryStore } from "../testing/in-memory-store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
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

  it("returns a 7-day Overview product pulse without DAU/WAU/MAU stubs", async () => {
    const { store, state } = createInMemoryStore();
    const now = new Date();
    state.chatTurns.push(
      {
        userId: 1,
        inputSource: "text",
        userContent: "Dober dan",
        aiReplyText: "Živijo!",
        hasAudio: false,
        createdAt: now,
      },
      {
        userId: 2,
        inputSource: "voice",
        userContent: "Kako si?",
        aiReplyText: "Dobro, hvala.",
        hasAudio: true,
        createdAt: now,
      },
      {
        userId: 1,
        inputSource: "text",
        userContent: "Kaj delaš?",
        aiReplyText: "Učim se.",
        hasAudio: false,
        createdAt: now,
      },
    );
    state.subscriptions.push(
      {
        userId: 3,
        provider: "stripe",
        providerId: "sub_active",
        status: "active",
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
      },
      {
        userId: 4,
        provider: "stripe",
        providerId: "sub_old",
        status: "canceled",
        expiresAt: new Date(now.getTime() - 86_400_000),
        createdAt: new Date(now.getTime() - 30 * 86_400_000),
      },
    );
    await store.recordOperationAttempt({
      userId: 1,
      operation: "correction",
      status: "success",
    });
    await store.recordOperationAttempt({
      userId: 2,
      operation: "tts",
      status: "fail",
      errorMessage: "TTS unavailable",
    });

    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database, { store });
    vi.spyOn(app.services.runtimeConfig, "get").mockResolvedValue("false");

    const response = await app.inject({
      method: "GET",
      url: "/v1/admin/dashboard",
      headers: { authorization: "Bearer token" },
    });
    expect(response.statusCode).toBe(200);
    const body = response.json<Record<string, unknown>>();
    expect(body).toMatchObject({
      window_days: 7,
      recently_active_learners: 2,
      practice_turns: 3,
      active_subscriptions: 1,
      new_subscriptions: 1,
      reliability_window_hours: 24,
      open_failures: 1,
      bot_private: false,
    });
    expect(body).not.toHaveProperty("dau");
    expect(body).not.toHaveProperty("wau");
    expect(body).not.toHaveProperty("mau");
    expect(body).not.toHaveProperty("settings_distributions");
    expect(body).not.toHaveProperty("usage_mix");
    expect(body).not.toHaveProperty("product_metrics");
    expect(body).not.toHaveProperty("retention");
    const operations = body.operations as Array<{
      operation: string;
      attempts: number;
      successes: number;
      failures: number;
    }>;
    expect(operations.map((row) => row.operation)).toEqual([
      "stt",
      "correction",
      "conversation",
      "tts",
      "how_to_say",
      "opener",
      "daily_phrase_generation",
      "subscription_checkout",
    ]);
    const byOp = Object.fromEntries(operations.map((row) => [row.operation, row]));
    expect(byOp.correction).toMatchObject({ attempts: 1, successes: 1, failures: 0 });
    expect(byOp.tts).toMatchObject({ attempts: 1, successes: 0, failures: 1 });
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
    const { store } = createInMemoryStore();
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
  OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
      SUBSCRIPTION_CHECKOUT_FALLBACK_URL: "https://checkout.test",
    });
    const opener = vi.fn();
    const app = createApp(blockedConfig, database, {
      store,
      messageService: { practice: vi.fn(), opener },
      stt: { transcribe: vi.fn() } as never,
    });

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

  it("returns a stable learner-facing detail for LLM provider failures", async () => {
    const { LlmGatewayError } = await import("../src/openrouter.js");
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const practice = vi
      .fn()
      .mockRejectedValue(new LlmGatewayError("OpenRouter returned 402", "provider", false));
    const app = createApp(config, database, {
      store,
      messageService: { practice, opener: vi.fn() },
      stt: { transcribe: vi.fn() } as never,
    });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue();
    vi.spyOn(app.services.subscriptions, "recordBillableUsage").mockResolvedValue();

    const response = await app.inject({
      method: "POST",
      url: "/v1/messages?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "Živjo" },
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({
      detail: "Practice is temporarily unavailable. Please try again.",
    });
    expect(JSON.stringify(response.json())).not.toContain("OpenRouter");
    await app.close();
  });

  it("rejects a second practice message while the first is still processing", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    let releasePractice!: () => void;
    const firstPracticeDone = new Promise<void>((resolve) => {
      releasePractice = resolve;
    });
    const practice = vi.fn(async () => {
      await firstPracticeDone;
      return {
        correction: null,
        correction_display: "none",
        reply: "Odgovor",
        tts_failed: false,
        timings: {},
        integration_errors: [],
      };
    });
    const app = createApp(config, database, {
      store,
      messageService: { practice, opener: vi.fn() },
      stt: { transcribe: vi.fn() } as never,
    });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue();
    const recordBillableUsage = vi
      .spyOn(app.services.subscriptions, "recordBillableUsage")
      .mockResolvedValue(1);

    const first = app.inject({
      method: "POST",
      url: "/v1/messages?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "Živjo" },
    });
    await vi.waitFor(() => expect(practice).toHaveBeenCalledTimes(1));

    const second = await app.inject({
      method: "POST",
      url: "/v1/messages?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "Še eno" },
    });

    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({
      detail: "I'm still working on your previous message. I'll be ready in a moment.",
    });
    expect(practice).toHaveBeenCalledTimes(1);
    expect(recordBillableUsage).not.toHaveBeenCalled();

    releasePractice();
    const firstResponse = await first;
    expect(firstResponse.statusCode).toBe(200);
    expect(recordBillableUsage).toHaveBeenCalledTimes(1);
    await app.close();
  });

  it("returns a stable learner-facing detail for speech provider failures", async () => {
    const { SpeechProviderError } = await import("../src/speech.js");
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      messageService: { practice: vi.fn(), opener: vi.fn() },
      stt: {
        transcribe: vi
          .fn()
          .mockRejectedValue(new SpeechProviderError("OpenRouter STT returned 503", "openai")),
      } as never,
    });

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/ogg" }), "voice.ogg");
    const response = await app.inject({
      method: "POST",
      url: "/v1/voice/transcribe?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: form,
    });

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({
      detail: "Voice processing is temporarily unavailable. Please try again.",
    });
    expect(JSON.stringify(response.json())).not.toContain("OpenRouter");
    await app.close();
  });
});
