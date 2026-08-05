import crypto from "node:crypto";

import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import { HowToSayService } from "../src/how-to-say-service.js";
import { MessageService } from "../src/message-service.js";
import { PhraseService } from "../src/phrase-service.js";
import type { SttProvider } from "../src/speech.js";
import { SubscriptionService } from "../src/subscription-service.js";
import { TRACKED_OPERATION_CATALOG } from "../src/tracked-operations.js";
import { createInMemoryStore } from "../testing/in-memory-store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
  STRIPE_SECRET_KEY: "sk_test",
  STRIPE_WEBHOOK_SECRET: "whsec_test",
  STRIPE_PRICE_ID: "price_monthly",
  STRIPE_SUCCESS_URL: "https://ok.test/success",
  STRIPE_CANCEL_URL: "https://ok.test/cancel",
});

function llmJson(payload: unknown) {
  return Response.json({
    model: "google/gemini-2.5-flash",
    choices: [{ message: { content: JSON.stringify(payload) } }],
  });
}

function llmText(text: string) {
  return Response.json({
    model: "google/gemini-2.5-flash",
    choices: [{ message: { content: text } }],
  });
}

function emptyMemoryUpdate() {
  return llmJson({
    interests: [],
    goals: [],
    situations: [],
    personal_facts: [],
    remove_personal_facts: [],
    open_threads: [],
  });
}

function stripeSignature(payload: string, secret: string): string {
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${payload}`, "utf8")
    .digest("hex");
  return `t=${timestamp},v1=${digest}`;
}

async function userToken(userId = 42) {
  return new SignJWT({ user_id: userId, kind: "access" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .sign(new TextEncoder().encode(config.jwtSecret));
}

function reliabilityByOp(body: {
  operations: Array<{
    operation: string;
    attempts: number;
    successes: number;
    failures: number;
    success_rate: number | null;
  }>;
}) {
  return Object.fromEntries(body.operations.map((row) => [row.operation, row]));
}

describe("practice-path reliability", () => {
  it("records STT/Correction/Conversation/TTS attempts and exposes them on admin Reliability", async () => {
    const { store } = createInMemoryStore({ replyMode: "voice" });
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    Object.assign(store, { query });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        llmJson({
          original: "Danes je lepo.",
          corrected: "Danes je lepo.",
          mistakes: [],
          fluency_tip: null,
        }),
      )
      .mockResolvedValueOnce(llmText("Res je. Kam greš?"))
      .mockResolvedValueOnce(emptyMemoryUpdate())
      .mockResolvedValueOnce(new Response("rate limited", { status: 429 }));
    const messageService = await MessageService.create(config, store, "prompts", fetchMock);
    const stt: SttProvider = {
      transcribe: vi.fn().mockResolvedValue({
        text: "Dober dan",
        latencyMs: 120,
        provider: "chain",
        model: "scribe_v2->fallback->gpt-4o-transcribe",
        rawResponse: { fallback_triggered: true },
      }),
    };
    const database = {
      pool: { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) },
      db: {},
    } as unknown as Database;
    const app = createApp(config, database, { store, messageService, stt });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue(undefined);
    vi.spyOn(app.services.subscriptions, "recordBillableUsage").mockResolvedValue(undefined);
    vi.spyOn(app.services.analytics, "record").mockResolvedValue(undefined);

    const practice = await app.inject({
      method: "POST",
      url: "/v1/messages?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: {
        text: "Danes je lepo.",
        input_source: "text",
      },
    });
    expect(practice.statusCode).toBe(200);
    expect(practice.json()).toMatchObject({ reply: "Res je. Kam greš?", tts_failed: true });

    const form = new FormData();
    form.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/ogg" }), "voice.ogg");
    const sttResponse = await app.inject({
      method: "POST",
      url: "/v1/voice/transcribe?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: form,
    });
    expect(sttResponse.statusCode).toBe(200);
    expect(sttResponse.json()).toMatchObject({ text: "Dober dan" });

    const reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    expect(reliability.statusCode).toBe(200);
    const body = reliability.json<{
      window_hours: number;
      operations: Array<{
        operation: string;
        attempts: number;
        successes: number;
        failures: number;
        success_rate: number | null;
      }>;
    }>();
    expect(body.window_hours).toBe(24);
    const byOp = reliabilityByOp(body);
    expect(byOp.correction).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });
    expect(byOp.conversation).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });
    expect(byOp.tts).toMatchObject({
      attempts: 1,
      successes: 0,
      failures: 1,
      success_rate: 0,
    });
    expect(byOp.stt).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });

    const failures = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability/failures?operation=tts",
      headers: { authorization: "Bearer token" },
    });
    expect(failures.statusCode).toBe(200);
    const failureBody = failures.json<{
      operation: string;
      total: number;
      failures: Array<{ operation: string; error_message: string | null }>;
    }>();
    expect(failureBody).toMatchObject({ operation: "tts", total: 1 });
    expect(failureBody.failures[0]?.operation).toBe("tts");
    expect(failureBody.failures[0]?.error_message ?? "").toMatch(/OpenRouter TTS|TTS/i);

    await app.close();
  });

  it("counts correction soft-fail without failing the practice turn", async () => {
    const { store } = createInMemoryStore({ replyMode: "text" });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }))
      .mockResolvedValueOnce(llmText("Danes je res lepo."))
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }))
      .mockResolvedValueOnce(emptyMemoryUpdate());
    const messageService = await MessageService.create(config, store, "prompts", fetchMock);
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      messageService,
      stt: { transcribe: vi.fn() } as unknown as SttProvider,
    });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue(undefined);
    vi.spyOn(app.services.subscriptions, "recordBillableUsage").mockResolvedValue(undefined);
    vi.spyOn(app.services.analytics, "record").mockResolvedValue(undefined);

    const practice = await app.inject({
      method: "POST",
      url: "/v1/messages?user_id=7",
      headers: { authorization: "Bearer token" },
      payload: {
        text: "Danes je lepo.",
        input_source: "text",
      },
    });
    expect(practice.statusCode).toBe(200);
    expect(practice.json()).toMatchObject({
      reply: "Danes je res lepo.",
      correction_display: "unavailable",
      tts_failed: false,
    });

    const reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    expect(reliability.statusCode).toBe(200);
    const byOp = reliabilityByOp(
      reliability.json<{
        operations: Array<{
          operation: string;
          attempts: number;
          successes: number;
          failures: number;
          success_rate: number | null;
        }>;
      }>(),
    );
    expect(byOp.correction).toMatchObject({ attempts: 1, successes: 0, failures: 1 });
    expect(byOp.conversation).toMatchObject({ attempts: 1, successes: 1, failures: 0 });
    expect(byOp.tts).toMatchObject({ attempts: 0, successes: 0, failures: 0 });

    await app.close();
  });
});

describe("full Tracked Operation catalog reliability", () => {
  it("lists all eight Tracked Operations on Reliability", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      stt: { transcribe: vi.fn() } as unknown as SttProvider,
    });
    const reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    expect(reliability.statusCode).toBe(200);
    const body = reliability.json<{
      operations: Array<{ operation: string; label: string }>;
    }>();
    expect(body.operations.map((row) => row.operation)).toEqual(
      TRACKED_OPERATION_CATALOG.map((item) => item.key),
    );
    await app.close();
  });

  it("records How-to-Say, Opener, Daily Phrase generation, and Subscription checkout write-then-read", async () => {
    const { store } = createInMemoryStore({ replyMode: "text" });
    Object.assign(store, {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
      learnerPhraseHistory: vi.fn().mockResolvedValue([]),
      learnerPhraseFeedback: vi.fn().mockResolvedValue({ moreLikeThis: [], notForMe: [] }),
      recordLearnerPhrase: vi.fn().mockImplementation(async (input) => ({
        id: 1,
        userId: input.userId,
        phraseText: input.phraseText,
        translation: input.translation,
        examples: input.examples,
        feedback: null,
        telegramDelivered: false,
        localDate: input.localDate,
        source: input.source ?? "daily",
        createdAt: new Date(),
      })),
      listRecentlyActiveLearners: vi
        .fn()
        .mockResolvedValue([{ userId: 42, telegramId: 99, uiLang: "en" }]),
      getLearnerPhraseForLocalDate: vi.fn().mockResolvedValue(null),
    });

    const howToSayFetch = vi.fn<typeof fetch>().mockResolvedValue(
      llmJson({
        phrase: "Na zdravje!",
        translation: "Cheers!",
        examples: ["Na zdravje! (Cheers!)"],
      }),
    );
    const openerFetch = vi.fn<typeof fetch>().mockResolvedValue(llmText("Živijo! Kako si?"));
    const phraseFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        llmJson({ phrases: Array.from({ length: 10 }, (_, i) => `Phrase ${i + 1}`) }),
      )
      .mockResolvedValueOnce(
        llmJson({
          phrase: "Se mi zdi.",
          translation: "It seems to me.",
          examples: ["Se mi zdi, da bo deževalo. (It seems to me that it will rain.)"],
        }),
      );
    const stripeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({ id: "cs_test_1", url: "https://checkout.stripe.test/cs_test_1" }),
      )
      .mockResolvedValueOnce(
        Response.json({
          id: "sub_1",
          status: "active",
          current_period_end: Math.floor(Date.now() / 1000) + 86_400,
        }),
      );

    const howToSayService = await HowToSayService.create(config, store, "prompts", howToSayFetch);
    const messageService = await MessageService.create(config, store, "prompts", openerFetch);
    const phraseService = await PhraseService.create(config, store, "prompts", phraseFetch);
    const pool = {
      query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
    };
    const subscriptions = new SubscriptionService(
      pool as never,
      {
        secretKey: "sk_test",
        webhookSecret: "whsec_test",
        priceId: "price_monthly",
        successUrl: "https://ok.test/success",
        cancelUrl: "https://ok.test/cancel",
      },
      "locales",
      stripeFetch,
      () => new Date(),
      store,
    );
    const database = { pool, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      messageService,
      howToSayService,
      phraseService,
      stt: { transcribe: vi.fn() } as unknown as SttProvider,
      services: {
        runtimeConfig: { get: vi.fn(), set: vi.fn() },
        accessControl: { check: vi.fn() },
        analytics: { record: vi.fn().mockResolvedValue(1) },
        rollouts: { evaluate: vi.fn() },
        subscriptions,
      } as never,
    });
    vi.spyOn(subscriptions, "assertCanPractice").mockResolvedValue(undefined);
    vi.spyOn(subscriptions, "recordBillableUsage").mockResolvedValue(undefined);
    vi.spyOn(subscriptions, "isPremium").mockResolvedValue(false);

    const how = await app.inject({
      method: "POST",
      url: "/v1/how-to-say?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "how do you say cheers?" },
    });
    expect(how.statusCode).toBe(200);

    const opener = await app.inject({
      method: "POST",
      url: "/v1/messages/opener?user_id=42",
      headers: { authorization: "Bearer token" },
    });
    expect(opener.statusCode).toBe(200);
    expect(opener.json()).toMatchObject({ reply: "Živijo! Kako si?" });

    const phrase = await app.inject({
      method: "POST",
      url: "/v1/admin/outreach/trigger?force=true",
      headers: { authorization: "Bearer token" },
    });
    expect(phrase.statusCode).toBe(200);
    expect(phrase.json()).toMatchObject({ status: "ok", delivered: 1 });

    const token = await userToken(42);
    const checkout = await app.inject({
      method: "GET",
      url: "/v1/me/subscription/checkout",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(checkout.statusCode).toBe(200);
    expect(checkout.json()).toMatchObject({
      checkout_url: "https://checkout.stripe.test/cs_test_1",
    });

    let reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    expect(reliability.statusCode).toBe(200);
    let byOp = reliabilityByOp(
      reliability.json<{
        operations: Array<{
          operation: string;
          attempts: number;
          successes: number;
          failures: number;
          success_rate: number | null;
        }>;
      }>(),
    );
    expect(byOp.how_to_say).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });
    expect(byOp.opener).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });
    expect(byOp.daily_phrase_generation).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });
    expect(byOp.subscription_checkout).toMatchObject({
      attempts: 1,
      successes: 0,
      failures: 0,
      success_rate: 0,
    });

    const payload = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          client_reference_id: "42",
          subscription: "sub_1",
          metadata: { user_id: "42" },
        },
      },
    });
    const webhook = await app.inject({
      method: "POST",
      url: "/v1/webhooks/stripe",
      headers: {
        "content-type": "application/json",
        "stripe-signature": stripeSignature(payload, "whsec_test"),
      },
      payload,
    });
    expect(webhook.statusCode).toBe(204);

    reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    byOp = reliabilityByOp(
      reliability.json<{
        operations: Array<{
          operation: string;
          attempts: number;
          successes: number;
          failures: number;
          success_rate: number | null;
        }>;
      }>(),
    );
    expect(byOp.subscription_checkout).toMatchObject({
      attempts: 1,
      successes: 1,
      failures: 0,
      success_rate: 1,
    });

    await app.close();
  });

  it("keeps abandoned Subscription checkout as attempt without forced fail", async () => {
    const { store } = createInMemoryStore();
    const stripeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ id: "cs_abandoned", url: "https://checkout.stripe.test/abandoned" }),
      );
    const pool = { query: vi.fn().mockResolvedValue({ rows: [] }) };
    const subscriptions = new SubscriptionService(
      pool as never,
      {
        secretKey: "sk_test",
        webhookSecret: "whsec_test",
        priceId: "price_monthly",
        successUrl: "https://ok.test/success",
        cancelUrl: "https://ok.test/cancel",
      },
      "locales",
      stripeFetch,
      () => new Date(),
      store,
    );
    const database = { pool, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      stt: { transcribe: vi.fn() } as unknown as SttProvider,
      services: {
        runtimeConfig: { get: vi.fn(), set: vi.fn() },
        accessControl: { check: vi.fn() },
        analytics: { record: vi.fn() },
        rollouts: { evaluate: vi.fn() },
        subscriptions,
      } as never,
    });
    vi.spyOn(subscriptions, "isPremium").mockResolvedValue(false);

    const token = await userToken(7);
    const checkout = await app.inject({
      method: "GET",
      url: "/v1/me/subscription/checkout",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(checkout.statusCode).toBe(200);

    const reliability = await app.inject({
      method: "GET",
      url: "/v1/admin/reliability",
      headers: { authorization: "Bearer token" },
    });
    const byOp = reliabilityByOp(
      reliability.json<{
        operations: Array<{
          operation: string;
          attempts: number;
          successes: number;
          failures: number;
          success_rate: number | null;
        }>;
      }>(),
    );
    expect(byOp.subscription_checkout).toMatchObject({
      attempts: 1,
      successes: 0,
      failures: 0,
      success_rate: 0,
    });

    await app.close();
  });
});
