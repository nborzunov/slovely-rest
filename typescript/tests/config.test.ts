import { describe, expect, it } from "vitest";

import { loadConfig } from "../src/config.js";

const base = {
  DATABASE_URL: "postgresql://postgres:postgres@localhost/slovely",
  REST_API_TOKEN: "rest-token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
};

describe("loadConfig", () => {
  it("loads strict defaults and purpose models", () => {
    const config = loadConfig(base);
    expect(config.port).toBe(8080);
    expect(config.openrouter.defaultModel).toBe("google/gemini-3-flash-preview");
    expect(config.openrouter.models).toEqual({
      conversation: "google/gemini-3-flash-preview",
      correction: "google/gemini-3.1-pro-preview",
      phrase: "google/gemini-3-flash-preview",
      evaluation: "google/gemini-3.1-pro-preview",
    });
    expect(config.serviceTokens.get("rest-token")).toBe("internal");
    expect(config.speech.sttProvider).toBe("chain");
    expect(config.speech.sttModel).toBe("scribe_v2->fallback->google/gemini-3.1-pro-preview@high");
    expect(config.speech.ttsModel).toBe("gpt-4o-mini-tts");
    expect(config.openrouter.maxTokens).toBe(8192);
    expect(config.runtimeDefaults.tts_provider).toBe("openai");
    expect(config.speech.openaiApiKey).toBe("openai-token");
  });

  it("rejects an inverted pool range", () => {
    expect(() =>
      loadConfig({ ...base, DATABASE_POOL_MIN_SIZE: "5", DATABASE_POOL_MAX_SIZE: "2" }),
    ).toThrow("DATABASE_POOL_MIN_SIZE");
  });

  it("retains the legacy ElevenLabs credential name used by existing deployments", () => {
    expect(
      loadConfig({
        ...base,
        ELEVENLABS_API_KEY: "",
        ELEVEN_API_KEY: "legacy-eleven-token",
      }).speech.elevenlabsApiKey,
    ).toBe("legacy-eleven-token");
    expect(
      loadConfig({
        ...base,
        ELEVEN_API_KEY: "legacy-eleven-token",
        ELEVENLABS_API_KEY: "canonical-eleven-token",
      }).speech.elevenlabsApiKey,
    ).toBe("canonical-eleven-token");
  });

  it("fails fast when ElevenLabs-backed STT has no credential", () => {
    expect(() => loadConfig({ ...base, ELEVENLABS_API_KEY: "" })).toThrow("ELEVENLABS_API_KEY");
  });

  it("caps OpenRouter completion tokens at 8192", () => {
    expect(() => loadConfig({ ...base, OPENROUTER_MAX_TOKENS: "8193" })).toThrow(
      "OPENROUTER_MAX_TOKENS",
    );
  });
});
