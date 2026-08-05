import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import {
  analyzeElevenLabs,
  ChainedStt,
  createStt,
  createSttForModel,
  QualityChainedStt,
  synthesizeSlovenian,
  type SttProvider,
} from "../src/speech.js";

describe("direct audio providers", () => {
  it("falls back across STT providers once", async () => {
    const first: SttProvider = { transcribe: vi.fn().mockRejectedValue(new Error("down")) };
    const second: SttProvider = {
      transcribe: vi
        .fn()
        .mockResolvedValue({ text: "živjo", provider: "second", model: "model", latencyMs: 10 }),
    };
    await expect(
      new ChainedStt([first, second]).transcribe(new Uint8Array([1]), "audio/ogg"),
    ).resolves.toMatchObject({
      text: "živjo",
      provider: "second",
    });
  });

  it("preserves the audio format in OpenAI STT multipart uploads", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ text: "Danes" }));
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
      OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
      STT_PROVIDER: "openai",
      STT_MODEL: "whisper-1",
    });
    const provider = createStt(config, fetchMock);
    await provider.transcribe(new Uint8Array([1, 2, 3]), "audio/wav");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/audio/transcriptions");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    expect(body).toBeInstanceOf(FormData);
    expect((body as FormData).get("file")).toMatchObject({ name: "voice.wav", type: "audio/wav" });
    expect((body as FormData).get("model")).toBe("whisper-1");
  });

  it("keeps a confident ElevenLabs Scribe v2 result", async () => {
    const primary: SttProvider = {
      transcribe: vi.fn().mockResolvedValue({
        text: "Danes je lepo vreme.",
        provider: "elevenlabs",
        model: "scribe_v2",
        latencyMs: 20,
        rawResponse: {
          text: "Danes je lepo vreme.",
          words: [
            { type: "word", logprob: -0.01 },
            { type: "word", logprob: -0.02 },
            { type: "word", logprob: -0.01 },
          ],
        },
      }),
    };
    const fallbackTranscribe = vi.fn();
    const fallback: SttProvider = { transcribe: fallbackTranscribe };
    const result = await new QualityChainedStt(
      primary,
      fallback,
      "scribe_v2->fallback->gemini-3.1-pro-preview@high",
    ).transcribe(new Uint8Array([1]), "audio/ogg");
    expect(result.text).toBe("Danes je lepo vreme.");
    expect(fallbackTranscribe).not.toHaveBeenCalled();
    expect(result.rawResponse).toMatchObject({ fallback_triggered: false });
  });

  it("falls back to Gemini when ElevenLabs confidence is suspicious", async () => {
    const primary: SttProvider = {
      transcribe: vi.fn().mockResolvedValue({
        text: "Napačen prepis",
        provider: "elevenlabs",
        model: "scribe_v2",
        latencyMs: 20,
        rawResponse: {
          text: "Napačen prepis",
          words: [
            { type: "word", logprob: -0.22 },
            { type: "word", logprob: -0.22 },
            { type: "word", logprob: -0.1 },
            { type: "word", logprob: -0.1 },
          ],
        },
      }),
    };
    const fallbackTranscribe = vi.fn().mockResolvedValue({
      text: "Pravilen prepis",
      provider: "gemini",
      model: "gemini-3.1-pro-preview@high",
      latencyMs: 30,
    });
    const fallback: SttProvider = { transcribe: fallbackTranscribe };
    const result = await new QualityChainedStt(
      primary,
      fallback,
      "scribe_v2->fallback->gemini-3.1-pro-preview@high",
    ).transcribe(new Uint8Array([1]), "audio/ogg");
    expect(result.text).toBe("Pravilen prepis");
    expect(fallbackTranscribe).toHaveBeenCalledOnce();
    expect(result.rawResponse).toMatchObject({
      fallback_triggered: true,
      decision: { reason: "elevenlabs_suspicious" },
    });
  });

  it("preserves the former confidence thresholds", () => {
    const analysis = analyzeElevenLabs({
      text: "test",
      provider: "elevenlabs",
      model: "scribe_v2",
      latencyMs: 1,
      rawResponse: {
        text: "test",
        words: [
          { type: "word", logprob: -0.16 },
          { type: "word", logprob: -0.16 },
        ],
      },
    });
    expect(analysis.suspicious).toBe(true);
    expect(analysis.reasons).toContain("low_avg_logprob");
  });

  it("sends audio, Slovenian prompt, previous assistant context, and reasoning via OpenRouter", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: "google/gemini-3.1-pro-preview",
        choices: [{ message: { content: '{"transcript":"Danes je lepo."}' } }],
      }),
    );
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
    });
    const provider = createSttForModel(
      config,
      "gemini",
      "google/gemini-3.1-pro-preview@high",
      fetchMock,
    );
    await provider.transcribe(new Uint8Array([1, 2, 3]), "audio/ogg", undefined, {
      previousAssistantMessage: "Kako je vreme danes?",
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://openrouter.ai/api/v1/chat/completions");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected JSON request");
    const request = JSON.parse(body) as {
      model: string;
      messages: Array<{ content: Array<Record<string, unknown>> }>;
      reasoning_effort?: string;
      response_format?: { type: string };
    };
    expect(request.model).toBe("google/gemini-3.1-pro-preview");
    expect(JSON.stringify(request.messages)).toContain("Kako je vreme danes?");
    expect(request.messages[0]?.content.some((part) => part.type === "input_audio")).toBe(true);
    expect(request.reasoning_effort).toBe("high");
    expect(request.response_format?.type).toBe("json_schema");
  });

  it("sends Slovenian TTS through OpenAI and transcodes for Telegram voice", async () => {
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
      OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new Uint8Array([1, 2, 3])));
    const transcode = vi.fn().mockResolvedValue(new Uint8Array([4, 5, 6]));
    await expect(synthesizeSlovenian(config, "Živjo", 0.9, fetchMock, transcode)).resolves.toEqual(
      new Uint8Array([4, 5, 6]),
    );
    expect(transcode).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected JSON request");
    expect(JSON.parse(body)).toMatchObject({
      input: "Živjo",
      speed: 0.9,
      model: "gpt-4o-mini-tts",
      response_format: "mp3",
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.openai.com/v1/audio/speech");
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer openai-token",
    });
  });

  it("includes OpenAI TTS rejection details", async () => {
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
      OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("bad response_format", { status: 400 }));

    const result = expect(synthesizeSlovenian(config, "Živjo", 1, fetchMock)).rejects;
    await result.toThrow("bad response_format");
    await result.toMatchObject({
      name: "SpeechProviderError",
      retryable: false,
    });
  });

  it("strips OpenRouter-style openai/ prefixes for direct OpenAI TTS", async () => {
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
      OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
      TTS_MODEL: "openai/gpt-4o-mini-tts",
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(new Uint8Array([1])));
    const transcode = vi.fn().mockResolvedValue(new Uint8Array([2]));
    await synthesizeSlovenian(config, "Živjo", 1, fetchMock, transcode);
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected JSON request");
    expect(JSON.parse(body).model).toBe("gpt-4o-mini-tts");
  });
});
