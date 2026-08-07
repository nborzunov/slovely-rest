import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "../infrastructure/config.js";
import { OpenRouterGateway, type LlmResult } from "../infrastructure/clients/openrouter.js";
import { localDateInLjubljana } from "./phrase-service.js";
import type { StorePort } from "../store.js";

const howToSaySchema = z.object({
  options: z.array(
    z.object({
      phrase: z.string().min(1),
      translation: z.string(),
      examples: z.array(z.string()).length(1),
      comparison: z.string().optional(),
    }),
  ).min(1).max(3),
});

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

type Telemetry = (result: LlmResult<unknown>) => Promise<void>;

const LANGUAGE_NAMES: Record<string, string> = {
  en: "English",
  sl: "Slovenian",
  ru: "Russian",
};

export type HowToSayResponse = {
  query: string;
  options: {
    phrase_text: string;
    translation: string;
    examples: string[];
    comparison?: string;
  }[];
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

      const primary = generated.value.options[0];
      if (!primary) {
        throw new Error("No options returned from LLM");
      }
      await this.store.recordLearnerPhrase({
        userId,
        phraseText: primary.phrase,
        translation: primary.translation,
        examples: primary.examples,
        localDate: localDateInLjubljana(now),
        source: "how_to_say",
        query: cleaned,
      });

      const headings: Record<string, string> = { en: "How to say", sl: "Kako reči", ru: "Как сказать" };
      const heading = headings[settings.uiLang] ?? headings.en;

      const lines = [`💬 <b>${heading}</b>`, ""];
      for (const opt of generated.value.options) {
        lines.push(`<i>${escapeHtml(opt.phrase)}</i>`);
        if (opt.translation) lines.push(`🇬🇧 ${escapeHtml(opt.translation)}`);
        if (opt.comparison) lines.push(`💡 <i>${escapeHtml(opt.comparison)}</i>`);
        
        const example = opt.examples[0];
        if (example) {
          const match = /^(.*)\(([^()]*)\)$/.exec(example);
          if (match) {
            lines.push(
              `🔹 <b>${escapeHtml(match[1]?.trim() ?? "")}</b>`,
              `<blockquote><i>${escapeHtml(match[2]?.trim() ?? "")}</i></blockquote>`,
            );
          } else {
            lines.push(`🔹 <i>${escapeHtml(example)}</i>`);
          }
        }
        lines.push("");
      }
      const card_html = lines.join("\n").trim();

      await this.store.recordOperationAttempt({
        userId,
        operation: "how_to_say",
        status: "success",
        details: {
          query: cleaned,
          phrase_text: primary.phrase,
          translation: primary.translation,
        },
      });

      return {
        query: cleaned,
        options: generated.value.options.map((opt) => ({
          phrase_text: opt.phrase,
          translation: opt.translation,
          examples: opt.examples,
          ...(opt.comparison !== undefined ? { comparison: opt.comparison } : {}),
        })),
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
