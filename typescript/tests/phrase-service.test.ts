import { readFile } from "node:fs/promises";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { loadConfig } from "../src/config.js";
import { PhraseService } from "../src/phrase-service.js";
import type { Store } from "../src/store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
});

function mockLlm(
  phrase = "Imeti polne roke dela",
  translation = "To have one's hands full",
  example = "Imam polne roke dela. (I have my hands full.)",
) {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        model: "provider/phrase",
        choices: [{ message: { content: JSON.stringify({ phrases: Array(10).fill("Phrase") }) } }],
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        model: "provider/phrase",
        choices: [
          {
            message: {
              content: JSON.stringify({
                phrase,
                translation,
                examples: [example],
              }),
            },
          },
        ],
      }),
    );
}

describe("PhraseService", () => {
  it("selects a Daily Phrase for a learner excluding that learner's history", async () => {
    const query = vi.fn<Store["query"]>();
    const getSettings = vi.fn<Store["getSettings"]>().mockResolvedValue({
      userId: 11,
      level: "beginner",
      topic: "everyday",
      uiLang: "ru",
      explanationLang: "en",
      sessionTopicText: null,
      pendingAction: null,
      awaitingTopicChangeOpener: false,
      pronouns: null,
      correctionMode: "comprehensive",
      replyMode: "text",
      voiceSpeed: "normal",
      explanationsInYourLanguage: false,
    } as never);
    const learnerPhraseHistory = vi
      .fn<Store["learnerPhraseHistory"]>()
      .mockResolvedValue(["Star phrase"]);
    const learnerPhraseFeedback = vi.fn<Store["learnerPhraseFeedback"]>().mockResolvedValue({
      moreLikeThis: ["Všeč mi je."],
      notForMe: ["Ne zanima me."],
    });
    const recordLearnerPhrase = vi.fn<Store["recordLearnerPhrase"]>().mockResolvedValue({
      id: 4,
      userId: 11,
      phraseText: "Imeti polne roke dela",
      translation: "Быть по уши в делах",
      examples: ["Imam polne roke dela. (Я по уши в делах.)"],
      feedback: null,
      telegramDelivered: false,
      localDate: "2026-07-19",
      createdAt: new Date("2026-07-19T08:00:00Z"),
    });
    const store = {
      query,
      getSettings,
      learnerPhraseHistory,
      learnerPhraseFeedback,
      recordLearnerPhrase,
      recordOperationAttempt: vi.fn().mockResolvedValue(undefined),
      getHistory: vi.fn().mockResolvedValue([]),
    } as unknown as Store;
    const fetchMock = mockLlm(
      "Imeti polne roke dela",
      "Быть по уши в делах",
      "Imam polne roke dela. (Я по уши в делах.)",
    );
    const service = await PhraseService.create(
      config,
      store,
      new URL("../../prompts", import.meta.url).pathname,
      fetchMock,
    );

    await expect(service.selectForLearner(11, "2026-07-19")).resolves.toMatchObject({
      id: 4,
      phraseText: "Imeti polne roke dela",
    });

    expect(learnerPhraseHistory).toHaveBeenCalledWith(11);
    expect(learnerPhraseFeedback).toHaveBeenCalledWith(11);
    expect(getSettings).toHaveBeenCalledWith(11);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const generateBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(generateBody.messages[0]?.content).toContain("Star phrase");
    expect(generateBody.messages[0]?.content).toContain("beginner");
    const selectBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(selectBody.messages[0]?.content).toContain("ru");
    expect(selectBody.messages[0]?.content).toContain("Všeč mi je.");
    expect(selectBody.messages[0]?.content).toContain("Ne zanima me.");
    expect(recordLearnerPhrase).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 11,
        phraseText: "Imeti polne roke dela",
        translation: "Быть по уши в делах",
        examples: ["Imam polne roke dela. (Я по уши в делах.)"],
        localDate: "2026-07-19",
      }),
    );
    for (const call of fetchMock.mock.calls) {
      const body = z
        .object({ model: z.string() })
        .passthrough()
        .parse(JSON.parse(String(call[1]?.body)) as unknown);
      expect(body.model).toBe(config.openrouter.models.phrase);
    }
    await expect(
      readFile(new URL("../../prompts/phrase_generate.txt", import.meta.url)),
    ).resolves.toBeTruthy();
  });

  it("falls back to a generic Daily Phrase when learner context is thin", async () => {
    const getSettings = vi.fn<Store["getSettings"]>().mockResolvedValue({
      userId: 12,
      level: "intermediate",
      topic: "everyday",
      uiLang: "en",
      explanationLang: "en",
      sessionTopicText: null,
      pendingAction: null,
      awaitingTopicChangeOpener: false,
      pronouns: null,
      correctionMode: "comprehensive",
      replyMode: "text",
      voiceSpeed: "normal",
      explanationsInYourLanguage: false,
    } as never);
    const store = {
      query: vi.fn(),
      getSettings,
      learnerPhraseHistory: vi.fn().mockResolvedValue([]),
      learnerPhraseFeedback: vi.fn().mockResolvedValue({ moreLikeThis: [], notForMe: [] }),
      recordLearnerPhrase: vi.fn().mockResolvedValue({
        id: 5,
        userId: 12,
        phraseText: "Se mi zdi.",
        translation: "It seems to me.",
        examples: ["Se mi zdi, da bo deževalo. (It seems to me that it will rain.)"],
        feedback: null,
        telegramDelivered: false,
        localDate: "2026-07-19",
        createdAt: new Date(),
      }),
      recordOperationAttempt: vi.fn().mockResolvedValue(undefined),
      getHistory: vi.fn().mockResolvedValue([]),
    } as unknown as Store;
    const fetchMock = mockLlm("Se mi zdi.", "It seems to me.");
    const service = await PhraseService.create(
      config,
      store,
      new URL("../../prompts", import.meta.url).pathname,
      fetchMock,
    );

    await expect(service.selectForLearner(12, "2026-07-19")).resolves.toMatchObject({ id: 5 });
    const generateBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
      messages: Array<{ content: string }>;
    };
    expect(generateBody.messages[0]?.content).toContain("(No history)");
    expect(generateBody.messages[0]?.content).toContain("generic");
  });
});
