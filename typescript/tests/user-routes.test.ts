import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import type { SttProvider } from "../src/speech.js";
import { createInMemoryStore } from "../testing/in-memory-store.js";

const PREMIUM_CARD_EN =
  "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
  SUBSCRIPTION_CHECKOUT_FALLBACK_URL: "https://checkout.test",
});

async function userToken(userId = 42) {
  return new SignJWT({ user_id: userId, kind: "access" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .sign(new TextEncoder().encode(config.jwtSecret));
}

function exhaustedTrialPool(uiLang = "en") {
  return {
    query: vi
      .fn()
      .mockResolvedValueOnce({ rows: [{ count: "0" }] })
      .mockResolvedValueOnce({ rows: [{ count: "10" }] })
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ ui_lang: uiLang }] }),
  };
}

function stubStt(): SttProvider {
  return { transcribe: vi.fn() } as unknown as SttProvider;
}

describe("user routes", () => {
  it("returns live Premium card paywall for authenticated web practice over quota", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: exhaustedTrialPool(), db: {} } as unknown as Database;
    const practice = vi.fn();
    const app = createApp(config, database, {
      store,
      messageService: { practice, opener: vi.fn() },
      stt: stubStt(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/messages",
      headers: { authorization: `Bearer ${await userToken()}` },
      payload: {
        text: "Pozdravljeni",
        input_source: "text",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      detail: PREMIUM_CARD_EN,
      paywall: { message: PREMIUM_CARD_EN, checkout_url: "https://checkout.test" },
    });
    expect(practice).not.toHaveBeenCalled();
    await app.close();
  });

  it("returns live Premium card when opener is requested without remaining practice turns", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: exhaustedTrialPool(), db: {} } as unknown as Database;
    const opener = vi.fn();
    const app = createApp(config, database, {
      store,
      messageService: { practice: vi.fn(), opener },
      stt: stubStt(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/messages/opener",
      headers: { authorization: `Bearer ${await userToken()}` },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      paywall: { message: PREMIUM_CARD_EN, checkout_url: "https://checkout.test" },
    });
    expect(opener).not.toHaveBeenCalled();
    await app.close();
  });

  it("blocks checkout generation for premium users", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database, {
      store,
      messageService: { practice: vi.fn(), opener: vi.fn() },
      stt: stubStt(),
    });
    vi.spyOn(app.services.subscriptions, "isPremium").mockResolvedValue(true);

    const response = await app.inject({
      method: "GET",
      url: "/v1/me/subscription/checkout",
      headers: { authorization: `Bearer ${await userToken()}` },
    });

    expect(response.statusCode).toBe(409);
    await app.close();
  });

  it("returns live Premium card when web How-to-Say is blocked", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: exhaustedTrialPool(), db: {} } as unknown as Database;
    const lookup = vi.fn();
    const app = createApp(config, database, {
      store,
      messageService: { practice: vi.fn(), opener: vi.fn() },
      howToSayService: { lookup },
      stt: stubStt(),
    });

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/how-to-say",
      headers: { authorization: `Bearer ${await userToken()}` },
      payload: { text: "how do you say cheers?" },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      paywall: { message: PREMIUM_CARD_EN, checkout_url: "https://checkout.test" },
    });
    expect(lookup).not.toHaveBeenCalled();
    await app.close();
  });

  it("records How-to-Say as billable usage without a Practice Turn", async () => {
    const { store } = createInMemoryStore();
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const lookup = vi.fn().mockResolvedValue({
      query: "cheers",
      phrase_text: "Na zdravje!",
      translation: "Cheers!",
      examples: ["Na zdravje! (Cheers!)"],
      card_html: "card",
    });
    const app = createApp(config, database, {
      store,
      messageService: { practice: vi.fn(), opener: vi.fn() },
      howToSayService: { lookup },
      stt: stubStt(),
    });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue(undefined);
    const recordBillableUsage = vi
      .spyOn(app.services.subscriptions, "recordBillableUsage")
      .mockResolvedValue(55);

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/how-to-say",
      headers: { authorization: `Bearer ${await userToken()}` },
      payload: { text: "cheers" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ phrase_text: "Na zdravje!" });
    expect(lookup).toHaveBeenCalledWith(42, "cheers");
    expect(recordBillableUsage).toHaveBeenCalledWith(42, "how_to_say");
    await app.close();
  });
});
