import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "./config.js";
import { OpenRouterGateway, type LlmResult } from "./openrouter.js";
import type { Store } from "./store.js";

const candidatesSchema = z.object({ phrases: z.array(z.string().min(1)).length(10) });
const selectedSchema = z.object({
  phrase: z.string().min(1),
  translation: z.string(),
  examples: z.array(z.string()).length(2),
});

type Telemetry = (result: LlmResult<unknown>) => Promise<void>;

export class PhraseService {
  private constructor(
    private readonly store: Store,
    private readonly gateway: OpenRouterGateway,
    private readonly generatePrompt: string,
    private readonly selectPrompt: string,
    private readonly telemetry: Telemetry,
  ) {}

  static async create(
    config: RestConfig,
    store: Store,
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

  async generate() {
    const history = await this.store.query<{ phrase_text: string }>(
      "SELECT phrase_text FROM phrase_of_the_day ORDER BY date_sent DESC",
    );
    const historyText = history.rows.length
      ? history.rows.map((row) => `- ${row.phrase_text}`).join("\n")
      : "(No history)";
    const candidates = await this.gateway.generate({
      purpose: "phrase",
      messages: [
        {
          role: "user",
          content: `${this.generatePrompt.replace("{history}", historyText)}\nReturn an object with one key named "phrases".`,
        },
      ],
      schema: candidatesSchema,
    });
    await this.telemetry(candidates);
    const numbered = candidates.value.phrases
      .map((phrase, index) => `${index + 1}. ${phrase}`)
      .join("\n");
    const selected = await this.gateway.generate({
      purpose: "phrase",
      messages: [{ role: "user", content: this.selectPrompt.replace("{phrases}", numbered) }],
      schema: selectedSchema,
    });
    await this.telemetry(selected);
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
      [selected.value.phrase, selected.value.translation, JSON.stringify(selected.value.examples)],
    );
    const phrase = inserted.rows[0];
    if (!phrase) throw new Error("Phrase insertion returned no row");
    return phrase;
  }
}
