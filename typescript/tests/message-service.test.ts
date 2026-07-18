import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { MessageService } from "../src/message-service.js";
import type { Store } from "../src/store.js";

function baseSettings(overrides: Record<string, unknown> = {}) {
  return {
    level: "intermediate",
    topic: "everyday",
    sessionTopicText: null,
    pronouns: "they",
    replyMode: "text",
    voiceSpeed: "normal",
    explanationsInYourLanguage: true,
    explanationLang: "en",
    awaitingTopicChangeOpener: false,
    ...overrides,
  };
}

describe("MessageService", () => {
  it("delivers conversation when the correction provider fails", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }))
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: "Danes je res lepo. Kako pa si ti?" } }],
        }),
      )
      .mockResolvedValueOnce(new Response("correction unavailable", { status: 503 }));
    const recordChatTurn = vi.fn().mockResolvedValue(undefined);
    const store = {
      getSettings: vi.fn().mockResolvedValue(baseSettings()),
      getHistory: vi.fn().mockResolvedValue([
        { role: "assistant", content: "Ali danes delaš od doma?" },
        { role: "user", content: "Da, običajno delam doma." },
        { role: "assistant", content: "In kaj delaš danes?" },
      ]),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      recordChatTurn,
      patchSettings: vi.fn(),
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/slovely",
        REST_API_TOKEN: "token",
        JWT_SECRET: "0123456789abcdef",
        OPENROUTER_API_KEY: "openrouter-token",
        OPENROUTER_MAX_RETRIES: "1",
      }),
      store,
      "prompts",
      fetchMock,
    );

    const response = await service.practice(99, "Danes je lepo.", "comprehensive");

    expect(response.reply).toBe("Danes je res lepo. Kako pa si ti?");
    expect(response.correction).toBeNull();
    expect(response.integration_errors).toEqual([
      expect.objectContaining({ step: "correction", error: "OpenRouter returned 503" }),
    ]);
    expect(recordChatTurn).toHaveBeenCalledWith(expect.objectContaining({ correction: null }));
    const correctionBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof correctionBody !== "string") throw new Error("Expected correction request body");
    const request = JSON.parse(correctionBody) as {
      messages: Array<{ role: string; content: string }>;
    };
    const prompt = request.messages[0]?.content ?? "";
    expect(prompt).toContain("ASSISTANT: In kaj delaš danes?");
    expect(prompt).toContain("word order, information structure");
    expect(prompt).toContain("fluency tip");
    expect(prompt).toContain("Learner message:\nDanes je lepo.");
    expect(prompt).not.toMatch(/\{(?:level|conversation_history|previous_assistant_message)\}/);
    const conversationBody = fetchMock.mock.calls[1]?.[1]?.body;
    if (typeof conversationBody !== "string") throw new Error("Expected conversation request body");
    const conversationRequest = JSON.parse(conversationBody) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(conversationRequest.messages[0]?.content).toContain("Ask exactly one easy follow-up");
    expect(conversationRequest.messages[0]?.content).not.toMatch(/\{(?:topic|history|level)\}/);
  });

  it("accepts and persists a fluency tip with the correction payload", async () => {
    const correctionPayload = {
      original: "Naredim kavo.",
      corrected: "Skuham kavo.",
      mistakes: [],
      fluency_tip: {
        span: "Naredim kavo",
        suggestion: "Skuham kavo",
        explanation: "For coffee, Slovenian usually uses 'skuhati'.",
        pattern: "skuhati kavo",
      },
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: JSON.stringify(correctionPayload) } }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: "Super. Kakšno kavo imaš najraje?" } }],
        }),
      );
    const recordChatTurn = vi.fn().mockResolvedValue(undefined);
    const store = {
      getSettings: vi.fn().mockResolvedValue(baseSettings({ topic: "food" })),
      getHistory: vi.fn().mockResolvedValue([]),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      recordChatTurn,
      patchSettings: vi.fn(),
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/slovely",
        REST_API_TOKEN: "token",
        JWT_SECRET: "0123456789abcdef",
        OPENROUTER_API_KEY: "openrouter-token",
        OPENROUTER_MAX_RETRIES: "1",
      }),
      store,
      "prompts",
      fetchMock,
    );

    const response = await service.practice(7, "Naredim kavo.", "comprehensive");

    expect(response.correction).toEqual(correctionPayload);
    expect(recordChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({ correction: correctionPayload }),
    );
  });

  it("accepts a correction response without a fluency tip", async () => {
    const correctionPayload = {
      original: "Jaz gre domov.",
      corrected: "Jaz grem domov.",
      mistakes: [
        {
          span: "gre",
          fix: "grem",
          type: "verb_form",
          explanation: "First person singular is grem.",
          severity: "critical",
        },
      ],
    };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: JSON.stringify(correctionPayload) } }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: "Aha. Kam greš?" } }],
        }),
      );
    const recordChatTurn = vi.fn().mockResolvedValue(undefined);
    const store = {
      getSettings: vi.fn().mockResolvedValue(baseSettings()),
      getHistory: vi.fn().mockResolvedValue([]),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      recordChatTurn,
      patchSettings: vi.fn(),
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/slovely",
        REST_API_TOKEN: "token",
        JWT_SECRET: "0123456789abcdef",
        OPENROUTER_API_KEY: "openrouter-token",
        OPENROUTER_MAX_RETRIES: "1",
      }),
      store,
      "prompts",
      fetchMock,
    );

    const response = await service.practice(7, "Jaz gre domov.", "comprehensive");

    expect(response.correction).toEqual({ ...correctionPayload, fluency_tip: null });
    expect(recordChatTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        correction: { ...correctionPayload, fluency_tip: null },
      }),
    );
  });

  it("clears awaiting topic selection and defaults to everyday when practice starts without a pick", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  original: "Živjo",
                  corrected: "Živjo",
                  mistakes: [],
                  fluency_tip: null,
                }),
              },
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-flash",
          choices: [{ message: { content: "Živjo! Kako si?" } }],
        }),
      );
    const patchSettings = vi.fn().mockResolvedValue(baseSettings({ topic: "everyday" }));
    const store = {
      getSettings: vi.fn().mockResolvedValue(baseSettings({ awaitingTopicChangeOpener: true })),
      getHistory: vi.fn().mockResolvedValue([]),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      recordChatTurn: vi.fn().mockResolvedValue(undefined),
      patchSettings,
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/slovely",
        REST_API_TOKEN: "token",
        JWT_SECRET: "0123456789abcdef",
        OPENROUTER_API_KEY: "openrouter-token",
        OPENROUTER_MAX_RETRIES: "1",
      }),
      store,
      "prompts",
      fetchMock,
    );

    await service.practice(3, "Živjo", "comprehensive");

    expect(patchSettings).toHaveBeenCalledWith(
      3,
      expect.objectContaining({
        awaitingTopicChangeOpener: false,
        topic: "everyday",
      }),
    );
  });

  it("builds a topic-aware opener prompt", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      Response.json({
        model: "google/gemini-2.5-flash",
        choices: [{ message: { content: "Živjo! Kaj bi danes naročil?" } }],
      }),
    );
    const store = {
      getSettings: vi.fn().mockResolvedValue(baseSettings({ topic: "food" })),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      patchSettings: vi.fn(),
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/slovely",
        REST_API_TOKEN: "token",
        JWT_SECRET: "0123456789abcdef",
        OPENROUTER_API_KEY: "openrouter-token",
        OPENROUTER_MAX_RETRIES: "1",
      }),
      store,
      "prompts",
      fetchMock,
    );

    const response = await service.opener(11);

    expect(response.reply).toBe("Živjo! Kaj bi danes naročil?");
    const body = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof body !== "string") throw new Error("Expected opener request body");
    const request = JSON.parse(body) as { messages: Array<{ role: string; content: string }> };
    const prompt = request.messages[0]?.content ?? "";
    expect(prompt).toContain("food, cafes");
    expect(prompt).toContain("Topic: food");
    expect(prompt).not.toMatch(/\{(?:topic|topic_description|level)\}/);
  });
});
