import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import {
  formatDailyPhraseCard,
  isDailyPhraseWindow,
  localDateInLjubljana,
  PhraseService,
} from "../src/phrase-service.js";
import type { Store } from "../src/store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
});

describe("Daily Phrase delivery", () => {
  it("uses Europe/Ljubljana local calendar date and 10:00 window", () => {
    // 2026-07-19 08:15 UTC == 10:15 CEST in Ljubljana
    const morning = new Date("2026-07-19T08:15:00Z");
    expect(localDateInLjubljana(morning)).toBe("2026-07-19");
    expect(isDailyPhraseWindow(morning)).toBe(true);
    expect(isDailyPhraseWindow(new Date("2026-07-19T07:15:00Z"))).toBe(false);
  });

  it("delivers phrase-only cards to Recently Active Learners and writes shared history", async () => {
    const morning = new Date("2026-07-19T08:10:00Z");
    const listRecentlyActiveLearners = vi.fn().mockResolvedValue([
      { userId: 11, telegramId: 99, uiLang: "en" },
      { userId: 12, telegramId: 100, uiLang: "ru" },
    ]);
    const recordAssistantTurn = vi.fn();
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 0 });
    const store = {
      listRecentlyActiveLearners,
      getLearnerPhraseForLocalDate: vi
        .fn()
        .mockResolvedValueOnce(null)
        .mockResolvedValueOnce({ id: 2 }),
      getSettings: vi.fn().mockResolvedValue({
        level: "intermediate",
        uiLang: "en",
      }),
      learnerPhraseHistory: vi.fn().mockResolvedValue([]),
      learnerPhraseFeedback: vi.fn().mockResolvedValue({ moreLikeThis: [], notForMe: [] }),
      getHistory: vi.fn().mockResolvedValue([]),
      recordLearnerPhrase: vi.fn().mockResolvedValue({
        id: 1,
        userId: 11,
        phraseText: "Se mi zdi.",
        translation: "It seems to me.",
        examples: ["Se mi zdi, da bo deževalo. (It seems to me that it will rain.)"],
        feedback: null,
        telegramDelivered: false,
        localDate: "2026-07-19",
        createdAt: morning,
      }),
      recordOperationAttempt: vi.fn().mockResolvedValue(undefined),
      recordAssistantTurn,
      query,
    } as unknown as Store;
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          model: "provider/phrase",
          choices: [
            { message: { content: JSON.stringify({ phrases: Array(10).fill("Phrase") }) } },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "provider/phrase",
          choices: [
            {
              message: {
                content: JSON.stringify({
                  phrase: "Se mi zdi.",
                  translation: "It seems to me.",
                  examples: ["Se mi zdi, da bo deževalo. (It seems to me that it will rain.)"],
                }),
              },
            },
          ],
        }),
      );
    const service = await PhraseService.create(
      config,
      store,
      new URL("../../prompts", import.meta.url).pathname,
      fetchMock,
    );

    await expect(service.deliverDailyPhrases(morning)).resolves.toEqual({
      status: "ok",
      delivered: 1,
      localDate: "2026-07-19",
    });
    expect(recordAssistantTurn).toHaveBeenCalledWith(11, expect.stringContaining("Daily Phrase"));
    expect(recordAssistantTurn.mock.calls[0]?.[1]).toContain("Tip:");
    expect(recordAssistantTurn.mock.calls[0]?.[1]).toContain("<b>Example:</b>");
    expect(listRecentlyActiveLearners).toHaveBeenCalledWith(morning);
  });

  it("skips delivery outside the 10:00 Europe/Ljubljana window", async () => {
    const listRecentlyActiveLearners = vi.fn();
    const store = { listRecentlyActiveLearners } as unknown as Store;
    const service = await PhraseService.create(
      config,
      store,
      new URL("../../prompts", import.meta.url).pathname,
      vi.fn(),
    );
    await expect(service.deliverDailyPhrases(new Date("2026-07-19T07:00:00Z"))).resolves.toEqual({
      status: "outside_window",
      delivered: 0,
      localDate: "2026-07-19",
    });
    expect(listRecentlyActiveLearners).not.toHaveBeenCalled();
  });

  it("formats the locked compact Daily Phrase card with one example and tip", () => {
    expect(
      formatDailyPhraseCard({
        phraseText: "Kako si?",
        translation: "How are you?",
        examples: ["Kako si danes? (How are you today?)", "Kako ste? (How are you — formal?)"],
        includeTip: true,
        uiLang: "en",
      }),
    ).toBe(
      "📅 <b>Daily Phrase</b>\n\n<i>Kako si?</i>\n\n🇬🇧 How are you?\n\n<b>Example:</b>\n🔹 <b>Kako si danes?</b>\n<blockquote><i>How are you today?</i></blockquote>\n\n💡 <i>Tip: Try using this phrase in your chat today.</i>",
    );
  });

  it("omits the tip when the card is paired with a practice prompt", () => {
    const card = formatDailyPhraseCard({
      phraseText: "Kako si?",
      translation: "How are you?",
      examples: ["Kako si danes? (How are you today?)"],
      includeTip: false,
      uiLang: "en",
    });
    expect(card).not.toContain("Tip:");
  });
});
