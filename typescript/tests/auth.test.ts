import { SignJWT } from "jose";
import { describe, expect, it } from "vitest";

import { serviceAuthenticator, userAuthenticator } from "../src/auth.js";
import { loadConfig } from "../src/config.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "internal-token",
  TELEGRAM_REST_API_TOKEN: "telegram-token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
});

describe("authentication", () => {
  it("maps service tokens to identities", async () => {
    const request = { headers: { authorization: "Bearer telegram-token" } } as never;
    await serviceAuthenticator(config)(request);
    expect(request).toMatchObject({ principal: { kind: "service", service: "telegram" } });
  });

  it("verifies user JWT identity", async () => {
    const token = await new SignJWT({ user_id: 42 })
      .setProtectedHeader({ alg: "HS256" })
      .setSubject("42")
      .sign(new TextEncoder().encode(config.jwtSecret));
    const request = { headers: { authorization: `Bearer ${token}` } } as never;
    await userAuthenticator(config)(request);
    expect(request).toMatchObject({ principal: { kind: "user", userId: 42 } });
  });
});
