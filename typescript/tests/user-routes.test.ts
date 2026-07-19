import { SignJWT } from "jose";
import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import { PaywallError } from "../src/subscription-service.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
});

async function userToken(userId = 42) {
  return new SignJWT({ user_id: userId, kind: "access" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(String(userId))
    .sign(new TextEncoder().encode(config.jwtSecret));
}

describe("user routes", () => {
  it("returns paywall payload for authenticated web practice over quota", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    app.decorate("messageService", {
      practice: vi.fn(),
      opener: vi.fn(),
    });
    app.decorate("stt", { transcribe: vi.fn() });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockRejectedValue(
      new PaywallError({
        detail: "Payment required",
        paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/messages",
      headers: { authorization: `Bearer ${await userToken()}` },
      payload: {
        text: "Pozdravljeni",
        correction_mode: "comprehensive",
        input_source: "text",
      },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      detail: "Payment required",
      paywall: { message: "Subscribe to continue", checkout_url: "https://checkout.test" },
    });
    await app.close();
  });

  it("returns paywall payload when opener is requested without remaining practice turns", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    const opener = vi.fn();
    app.decorate("messageService", { practice: vi.fn(), opener });
    app.decorate("stt", { transcribe: vi.fn() });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockRejectedValue(
      new PaywallError({
        detail:
          "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
        paywall: {
          message:
            "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
          checkout_url: "https://checkout.test",
        },
      }),
    );

    const response = await app.inject({
      method: "POST",
      url: "/v1/me/messages/opener",
      headers: { authorization: `Bearer ${await userToken()}` },
    });

    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      paywall: {
        message:
          "✨ Continue with Premium\n\nYou've used all 10 free practice turns. Subscribe to keep chatting with Slovely.",
        checkout_url: "https://checkout.test",
      },
    });
    expect(opener).not.toHaveBeenCalled();
    await app.close();
  });

  it("blocks checkout generation for premium users", async () => {
    const database = { pool: { query: vi.fn() }, db: {} } as unknown as Database;
    const app = createApp(config, database);
    app.decorate("messageService", { practice: vi.fn(), opener: vi.fn() });
    app.decorate("stt", { transcribe: vi.fn() });
    vi.spyOn(app.services.subscriptions, "isPremium").mockResolvedValue(true);

    const response = await app.inject({
      method: "GET",
      url: "/v1/me/subscription/checkout",
      headers: { authorization: `Bearer ${await userToken()}` },
    });

    expect(response.statusCode).toBe(409);
    await app.close();
  });
});
