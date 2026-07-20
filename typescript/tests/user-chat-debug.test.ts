import { describe, expect, it, vi } from "vitest";

import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import type { Database } from "../src/database.js";
import { HowToSayService } from "../src/how-to-say-service.js";
import { MessageService } from "../src/message-service.js";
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

describe("user chat debug", () => {
  it("exposes Practice Turns and How-to-Say Queries on admin user detail", async () => {
    const { store } = createInMemoryStore({ replyMode: "text" });
    const query = vi.fn(async (sql: string, values: unknown[] = []) => {
      if (sql.includes("FROM users WHERE id") && values[0] === 42) {
        return {
          rows: [
            {
              id: 42,
              username: "learner",
              first_name: "Nika",
              first_seen_at: "2026-07-01T00:00:00.000Z",
              last_seen_at: "2026-07-20T00:00:00.000Z",
              ban_status: "none",
              is_admin: false,
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    });
    Object.assign(store, {
      query,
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
    });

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
      .mockResolvedValueOnce(
        llmJson({
          phrase: "Na zdravje!",
          translation: "Cheers!",
          examples: ["Na zdravje!"],
        }),
      );

    const messageService = await MessageService.create(config, store, "prompts", fetchMock);
    const howToSayService = await HowToSayService.create(config, store, "prompts", fetchMock);
    const database = {
      pool: { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) },
      db: {},
    } as unknown as Database;
    const app = createApp(config, database, { store, messageService, howToSayService });
    vi.spyOn(app.services.subscriptions, "assertCanPractice").mockResolvedValue(undefined);
    vi.spyOn(app.services.subscriptions, "recordBillableUsage").mockResolvedValue(1);
    vi.spyOn(app.services.subscriptions, "isPremium").mockResolvedValue(false);
    vi.spyOn(app.services.subscriptions, "getLifetimeBillableUsage").mockResolvedValue(2);
    vi.spyOn(app.services.subscriptions, "listSubscriptions").mockResolvedValue([]);
    vi.spyOn(app.services.analytics, "record").mockResolvedValue(undefined);

    const practice = await app.inject({
      method: "POST",
      url: "/v1/messages?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: {
        text: "Danes je lepo.",
        correction_mode: "comprehensive",
        input_source: "voice",
      },
    });
    expect(practice.statusCode).toBe(200);

    const how = await app.inject({
      method: "POST",
      url: "/v1/how-to-say?user_id=42",
      headers: { authorization: "Bearer token" },
      payload: { text: "how do you say cheers?" },
    });
    expect(how.statusCode).toBe(200);

    const detail = await app.inject({
      method: "GET",
      url: "/v1/admin/users/42",
      headers: { authorization: "Bearer token" },
    });
    expect(detail.statusCode).toBe(200);
    const body = detail.json<{
      practice_turns: Array<{
        learner_input: string;
        correction_summary: unknown;
        tutor_reply: string;
        voice: boolean;
        created_at: string;
      }>;
      how_to_say_queries: Array<{
        query: string;
        phrase_text: string;
        translation: string;
        created_at: string;
      }>;
      history?: unknown;
    }>();

    expect(body.practice_turns).toHaveLength(1);
    expect(body.practice_turns[0]).toMatchObject({
      learner_input: "Danes je lepo.",
      tutor_reply: "Res je. Kam greš?",
      voice: true,
    });
    expect(body.practice_turns[0]?.correction_summary).toMatchObject({
      corrected: "Danes je lepo.",
    });
    expect(body.practice_turns[0]?.created_at).toEqual(expect.any(String));

    expect(body.how_to_say_queries).toHaveLength(1);
    expect(body.how_to_say_queries[0]).toMatchObject({
      query: "how do you say cheers?",
      phrase_text: "Na zdravje!",
      translation: "Cheers!",
    });
    expect(body.how_to_say_queries[0]?.created_at).toEqual(expect.any(String));

    expect(body.history).toBeUndefined();

    const other = await app.inject({
      method: "GET",
      url: "/v1/admin/users/99",
      headers: { authorization: "Bearer token" },
    });
    expect(other.statusCode).toBe(404);

    await app.close();
  });

  it("does not expose a global cross-user chat search route", async () => {
    const { store } = createInMemoryStore();
    Object.assign(store, { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) });
    const database = {
      pool: { query: vi.fn().mockResolvedValue({ rows: [], rowCount: 0 }) },
      db: {},
    } as unknown as Database;
    const app = createApp(config, database, { store });

    for (const url of [
      "/v1/admin/chat/search",
      "/v1/admin/practice-turns",
      "/v1/admin/how-to-say-queries",
    ]) {
      const response = await app.inject({
        method: "GET",
        url,
        headers: { authorization: "Bearer token" },
      });
      expect(response.statusCode).toBe(404);
    }

    await app.close();
  });
});
