import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { MessageService } from "../src/message-service.js";
import type { Store } from "../src/store.js";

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
      getSettings: vi.fn().mockResolvedValue({
        level: "intermediate",
        topic: "everyday",
        sessionTopicText: null,
        pronouns: "they",
        replyMode: "text",
        voiceSpeed: "normal",
      }),
      getHistory: vi.fn().mockResolvedValue([
        { role: "assistant", content: "Ali danes delaš od doma?" },
        { role: "user", content: "Da, običajno delam doma." },
        { role: "assistant", content: "In kaj delaš danes?" },
      ]),
      appendHistory: vi.fn().mockResolvedValue(undefined),
      recordChatTurn,
    } as unknown as Store;
    const service = await MessageService.create(
      loadConfig({
        DATABASE_URL: "postgresql://localhost/chatty",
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
    expect(prompt).toContain("nativeness");
    expect(prompt).toContain("Learner message:\nDanes je lepo.");
    expect(prompt).not.toMatch(/\{(?:level|conversation_history|previous_assistant_message)\}/);
  });
});
