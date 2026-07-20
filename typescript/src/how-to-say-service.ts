import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "./config.js";
import { OpenRouterGateway, type LlmResult } from "./openrouter.js";
import { formatDailyPhraseCard, localDateInLjubljana } from "./phrase-service.js";
import type { StorePort } from "./store.js";

const howToSaySchema = z.object({
  phrase: z.string().min(1),
  translation: z.string(),
  examples: z.array(z.string()).length(1),
});

type Telemetry = (result: LlmResult<unknown>) => Promise<void>;

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  sl: "Slovenian",
  ru: "Russian",
};

export type HowToSayResponse = {
  query: string;
  phrase_text: string;
  translation: string;
  examples: string[];
  card_html: string;
};

export class HowToSayService {
  private constructor(
    private readonly store: StorePort,
    private readonly gateway: OpenRouterGateway,
    private readonly prompt: string,
    private readonly telemetry: Telemetry,
  ) {}

  static async create(
    config: RestConfig,
    store: StorePort,
    promptsDirectory = "prompts",
    fetchImpl: typeof fetch = fetch,
    telemetry: Telemetry = () => Promise.resolve(),
  ): Promise<HowToSayService> {
    const prompt = await readFile(join(promptsDirectory, "how_to_say.txt"), "utf8");
    return new HowToSayService(
      store,
      new OpenRouterGateway(config.openrouter, fetchImpl),
      prompt,
      telemetry,
    );
  }

  async lookup(userId: number, query: string, now = new Date()): Promise<HowToSayResponse> {
    const cleaned = query.trim();
    if (!cleaned) {
      throw Object.assign(new Error("How-to-Say query is required"), { statusCode: 422 });
    }
    try {
      const settings = await this.store.getSettings(userId);
      const languageName = LANGUAGE_NAMES[settings.uiLang] ?? settings.uiLang;
      const prompt = this.prompt
        .replace("{query}", cleaned)
        .replace("{level}", settings.level)
        .replace("{ui_lang}", settings.uiLang)
        .replace("{language_name}", languageName);
      const generated = await this.gateway.generate({
        purpose: "phrase",
        messages: [{ role: "user", content: prompt }],
        schema: howToSaySchema,
      });
      await this.telemetry(generated);

      await this.store.recordLearnerPhrase({
        userId,
        phraseText: generated.value.phrase,
        translation: generated.value.translation,
        examples: generated.value.examples,
        localDate: localDateInLjubljana(now),
        source: "how_to_say",
        query: cleaned,
      });

      const card_html = formatDailyPhraseCard({
        phraseText: generated.value.phrase,
        translation: generated.value.translation,
        examples: generated.value.examples,
        includeTip: false,
        uiLang: settings.uiLang,
        variant: "how_to_say",
      });

      await this.store.recordOperationAttempt({
        userId,
        operation: "how_to_say",
        status: "success",
        details: {
          query: cleaned,
          phrase_text: generated.value.phrase,
          translation: generated.value.translation,
        },
      });

      return {
        query: cleaned,
        phrase_text: generated.value.phrase,
        translation: generated.value.translation,
        examples: generated.value.examples,
        card_html,
      };
    } catch (error) {
      await this.store.recordOperationAttempt({
        userId,
        operation: "how_to_say",
        status: "fail",
        errorMessage: error instanceof Error ? error.message : "How-to-Say lookup failed",
        details: { query: cleaned },
      });
      throw error;
    }
  }
}
