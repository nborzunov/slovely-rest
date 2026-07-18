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
