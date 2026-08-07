import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "../infrastructure/config.js";
import { OpenRouterGateway, type LlmResult } from "../infrastructure/clients/openrouter.js";
import type { StorePort } from "../store.js";

const candidatesSchema = z.object({ phrases: z.array(z.string().min(1)).length(10) });
const selectedSchema = z.object({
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

export class PhraseService {
  private constructor(
    private readonly store: StorePort,
    private readonly gateway: OpenRouterGateway,
    private readonly generatePrompt: string,
    private readonly selectPrompt: string,
    private readonly telemetry: Telemetry,
  ) {}

  static async create(
    config: RestConfig,
    store: StorePort,
    promptsDirectory = "prompts",
    fetchImpl: typeof fetch = fetch,
    telemetry: Telemetry = () => Promise.resolve(),
  ): Promise<PhraseService> {
    const [generatePrompt, selectPrompt] = await Promise.all([
      readFile(join(promptsDirectory, "phrase_generate.txt"), "utf8"),
      readFile(join(promptsDirectory, "phrase_select.txt"), "utf8"),
    ]);
    return new PhraseService(
      store,
      new OpenRouterGateway(config.openrouter, fetchImpl),
      generatePrompt,
      selectPrompt,
      telemetry,
    );
  }

  /** @deprecated Prefer selectForLearner / deliverDailyPhrases for personalized Daily Phrases. */
  async generate() {
    const delivery = await this.selectForLearner(0, localDateInLjubljana(new Date()), {
      forceGeneric: true,
      skipPersist: true,
    });
    const inserted = await this.store.query<{
      id: number;
      phrase_text: string;
      translation: string | null;
      examples: string[] | null;
      date_sent: Date;
      useful_count: number;
      not_useful_count: number;
      telegram_broadcasted: boolean;
    }>(
      `INSERT INTO phrase_of_the_day
         (phrase_text, translation, examples, date_sent, useful_count, not_useful_count, telegram_broadcasted)
       VALUES ($1, $2, $3::jsonb, NOW(), 0, 0, false)
       RETURNING *`,
      [delivery.phraseText, delivery.translation, JSON.stringify(delivery.examples)],
    );
    const phrase = inserted.rows[0];
    if (!phrase) throw new Error("Phrase insertion returned no row");
    return phrase;
  }

  async selectForLearner(
    userId: number,
    localDate: string,
    options: {
      forceGeneric?: boolean;
      skipPersist?: boolean;
      personalizationContext?: string;
    } = {},
  ) {
    const track = userId > 0;
    try {
      const settings =
        userId > 0
          ? await this.store.getSettings(userId)
          : {
              level: "intermediate",
              uiLang: "en",
            };
      const history = userId > 0 ? await this.store.learnerPhraseHistory(userId) : [];
      const feedback =
        userId > 0
          ? await this.store.learnerPhraseFeedback(userId)
          : { moreLikeThis: [] as string[], notForMe: [] as string[] };
      const conversation =
        userId > 0 && !options.forceGeneric ? await this.store.getHistory(userId) : [];
      const thinContext =
        options.forceGeneric ||
        (history.length === 0 &&
          feedback.moreLikeThis.length === 0 &&
          feedback.notForMe.length === 0 &&
          conversation.length === 0 &&
          !options.personalizationContext);

      const historyText = history.length
        ? history.map((phrase) => `- ${phrase}`).join("\n")
        : "(No history)";
      const personalization = options.forceGeneric
        ? "Context is insufficient for personalization. Generate high-quality generic everyday phrases. Ignore any stale chat topics or Learner Memory details."
        : thinContext
          ? "Context is insufficient for personalization. Generate high-quality generic everyday phrases."
          : [
              "Personalize toward this learner's level and prior phrase feedback when helpful.",
              options.personalizationContext
                ? `Learner Memory / outreach context:\n${options.personalizationContext}`
                : "",
            ]
              .filter(Boolean)
              .join("\n");
      const generatePrompt = this.generatePrompt
        .replace("{history}", historyText)
        .replace("{level}", settings.level)
        .replace("{personalization}", personalization);
      const candidates = await this.gateway.generate({
        purpose: "phrase",
        messages: [
          {
            role: "user",
            content: `${generatePrompt}\nReturn an object with one key named "phrases".`,
          },
        ],
        schema: candidatesSchema,
      });
      await this.telemetry(candidates);
      const numbered = candidates.value.phrases
        .map((phrase, index) => `${index + 1}. ${phrase}`)
        .join("\n");
      const languageName = LANGUAGE_NAMES[settings.uiLang] ?? settings.uiLang;
      const feedbackBlock = [
        feedback.moreLikeThis.length
          ? `More like this:\n${feedback.moreLikeThis.map((p) => `- ${p}`).join("\n")}`
          : "More like this: (none)",
        feedback.notForMe.length
          ? `Not for me:\n${feedback.notForMe.map((p) => `- ${p}`).join("\n")}`
          : "Not for me: (none)",
      ].join("\n");
      const selectPrompt = this.selectPrompt
        .replace("{phrases}", numbered)
        .replace("{level}", settings.level)
        .replace("{ui_lang}", settings.uiLang)
        .replace("{language_name}", languageName)
        .replace("{feedback}", feedbackBlock)
        .replace("{mode}", thinContext ? "generic" : "personalized");
      const selected = await this.gateway.generate({
        purpose: "phrase",
        messages: [{ role: "user", content: selectPrompt }],
        schema: selectedSchema,
      });
      await this.telemetry(selected);

      const delivery =
        options.skipPersist || userId <= 0
          ? {
              id: 0,
              userId,
              phraseText: selected.value.phrase,
              translation: selected.value.translation,
              examples: selected.value.examples,
              feedback: null,
              telegramDelivered: false,
              localDate,
              createdAt: new Date(),
            }
          : await this.store.recordLearnerPhrase({
              userId,
              phraseText: selected.value.phrase,
              translation: selected.value.translation,
              examples: selected.value.examples,
              localDate,
            });

      if (track) {
        await this.store.recordOperationAttempt({
          userId,
          operation: "daily_phrase_generation",
          status: "success",
        });
      }

      return delivery;
    } catch (error) {
      if (track) {
        await this.store.recordOperationAttempt({
          userId,
          operation: "daily_phrase_generation",
          status: "fail",
          errorMessage: error instanceof Error ? error.message : "Daily Phrase generation failed",
        });
      }
      throw error;
    }
  }

  async deliverDailyPhrases(now = new Date(), options: { force?: boolean } = {}) {
    if (!options.force && !isDailyPhraseWindow(now)) {
      return {
        status: "outside_window" as const,
        delivered: 0,
        localDate: localDateInLjubljana(now),
      };
    }
    const localDate = localDateInLjubljana(now);
    const learners = await this.store.listRecentlyActiveLearners(now);
    let delivered = 0;
    for (const learner of learners) {
      const existing = await this.store.getLearnerPhraseForLocalDate(learner.userId, localDate);
      if (existing) continue;
      const phrase = await this.selectForLearner(learner.userId, localDate);
      const card = formatDailyPhraseCard({
        phraseText: phrase.phraseText,
        translation: phrase.translation ?? "",
        examples: phrase.examples ?? [],
        includeTip: true,
        uiLang: learner.uiLang,
      });
      await this.store.recordAssistantTurn(learner.userId, card);
      await this.store.query(
        `INSERT INTO phrase_of_the_day
           (phrase_text, translation, examples, date_sent, useful_count, not_useful_count, telegram_broadcasted)
         VALUES ($1, $2, $3::jsonb, NOW(), 0, 0, true)`,
        [phrase.phraseText, phrase.translation, JSON.stringify(phrase.examples)],
      );
      delivered += 1;
    }
    return { status: "ok" as const, delivered, localDate };
  }
}

export function localDateInLjubljana(now: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Ljubljana",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function isDailyPhraseWindow(now: Date): boolean {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Europe/Ljubljana",
      hour: "numeric",
      hourCycle: "h23",
    }).format(now),
  );
  return hour === 10;
}

const DAILY_HEADINGS: Record<string, string> = {
  en: "Daily Phrase",
  sl: "Dnevna fraza",
  ru: "Фраза дня",
};

const HOW_TO_SAY_HEADINGS: Record<string, string> = {
  en: "How to say",
  sl: "Kako reči",
  ru: "Как сказать",
};

const TIPS: Record<string, string> = {
  en: "Tip: Try using this phrase in your chat today.",
  sl: "Nasvet: Poskusi danes uporabiti to frazo v pogovoru.",
  ru: "Подсказка: Попробуй использовать эту фразу в чате сегодня.",
};

const EXAMPLE_LABELS: Record<string, string> = {
  en: "Example:",
  sl: "Primer:",
  ru: "Пример:",
};

export function formatDailyPhraseCard(input: {
  phraseText: string;
  translation: string;
  examples: string[];
  includeTip: boolean;
  uiLang: string;
  variant?: "daily" | "how_to_say";
}): string {
  const variant = input.variant ?? "daily";
  const headings = variant === "how_to_say" ? HOW_TO_SAY_HEADINGS : DAILY_HEADINGS;
  const heading = headings[input.uiLang] ?? headings.en;
  const exampleLabel = EXAMPLE_LABELS[input.uiLang] ?? EXAMPLE_LABELS.en;
  const tip = TIPS[input.uiLang] ?? TIPS.en;
  const emblem = variant === "how_to_say" ? "💬" : "📅";
  const lines = [`${emblem} <b>${heading}</b>`, "", `<i>${escapeHtml(input.phraseText)}</i>`];
  if (input.translation) lines.push("", `🇬🇧 ${escapeHtml(input.translation)}`);
  const example = input.examples[0];
  if (example) {
    lines.push("", `<b>${exampleLabel}</b>`);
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
  if (input.includeTip) lines.push("", `💡 <i>${tip}</i>`);
  return lines.join("\n");
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}
