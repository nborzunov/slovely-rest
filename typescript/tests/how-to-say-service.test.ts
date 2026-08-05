import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { HowToSayService } from "../src/how-to-say-service.js";
import { formatDailyPhraseCard } from "../src/phrase-service.js";
import type { Store } from "../src/store.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  ELEVENLABS_API_KEY: "eleven-token",
});

describe("HowToSayService", () => {
  it("returns a Daily Phrase–style card and records the phrase for future exclusion", async () => {
    const recordLearnerPhrase = vi.fn<Store["recordLearnerPhrase"]>().mockResolvedValue({
      id: 7,
      userId: 11,
      phraseText: "Na zdravje!",
      translation: "Cheers! / Bless you!",
      examples: ["Na zdravje! (Cheers!)"],
      feedback: null,
      telegramDelivered: false,
      localDate: "2026-07-19",
      source: "how_to_say",
      createdAt: new Date("2026-07-19T08:00:00Z"),
    });
    const recordAssistantTurn = vi.fn();
    const recordChatTurn = vi.fn();
    const store = {
      getSettings: vi.fn().mockResolvedValue({
        level: "beginner",
        uiLang: "en",
      }),
      recordLearnerPhrase,
      recordOperationAttempt: vi.fn().mockResolvedValue(undefined),
      recordAssistantTurn,
      recordChatTurn,
    } as unknown as Store;
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: "provider/phrase",
        choices: [
          {
            message: {
              content: JSON.stringify({
                phrase: "Na zdravje!",
                translation: "Cheers! / Bless you!",
                examples: ["Na zdravje! (Cheers!)"],
              }),
            },
          },
        ],
      }),
    );

    const service = await HowToSayService.create(
      config,
      store,
      new URL("../../prompts", import.meta.url).pathname,
      fetchImpl,
    );
    const result = await service.lookup(11, "how do you say cheers?");

    expect(result).toEqual({
      query: "how do you say cheers?",
      phrase_text: "Na zdravje!",
      translation: "Cheers! / Bless you!",
      examples: ["Na zdravje! (Cheers!)"],
      card_html: formatDailyPhraseCard({
        phraseText: "Na zdravje!",
        translation: "Cheers! / Bless you!",
        examples: ["Na zdravje! (Cheers!)"],
        includeTip: false,
        uiLang: "en",
        variant: "how_to_say",
      }),
    });
    expect(result.card_html).toContain("💬");
    expect(result.card_html).toContain("How to say");
    expect(result.card_html).not.toContain("Tip:");
    expect(recordLearnerPhrase).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 11,
        phraseText: "Na zdravje!",
        source: "how_to_say",
      }),
    );
    expect(recordAssistantTurn).not.toHaveBeenCalled();
    expect(recordChatTurn).not.toHaveBeenCalled();
  });

  it("formats How-to-Say cards with localized labels", () => {
    expect(
      formatDailyPhraseCard({
        phraseText: "Na zdravje!",
        translation: "На здоровье!",
        examples: ["Na zdravje! (На здоровье!)"],
        includeTip: false,
        uiLang: "ru",
        variant: "how_to_say",
      }),
    ).toContain("Как сказать");
  });
});
