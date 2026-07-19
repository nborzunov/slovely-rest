import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import { MessageService } from "../src/message-service.js";
import type { SttProvider } from "../src/speech.js";
import { createInMemoryStore } from "../testing/in-memory-store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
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
      .mockResolvedValueOnce(emptyMemoryUpdate());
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
        correction_mode: "comprehensive",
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
    const byOp = Object.fromEntries(body.operations.map((row) => [row.operation, row]));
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
    expect(failureBody.failures[0]?.error_message ?? "").toMatch(/OPENAI_API_KEY|TTS/i);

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
        correction_mode: "comprehensive",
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
    const byOp = Object.fromEntries(
      reliability
        .json<{
          operations: Array<{
            operation: string;
            attempts: number;
            successes: number;
            failures: number;
          }>;
        }>()
        .operations.map((row) => [row.operation, row]),
    );
    expect(byOp.correction).toMatchObject({ attempts: 1, successes: 0, failures: 1 });
    expect(byOp.conversation).toMatchObject({ attempts: 1, successes: 1, failures: 0 });
    expect(byOp.tts).toMatchObject({ attempts: 0, successes: 0, failures: 0 });

    await app.close();
  });
});
