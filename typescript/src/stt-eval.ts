import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

import { OpenRouterGateway } from "./openrouter.js";
import { createSttForModel, type Transcription } from "./speech.js";
import type { RestConfig } from "./config.js";
import type { StorePort } from "./store.js";

export type SttEvalModel = { provider: string; model: string };

function cleanText(text: string): string {
  return text
    .toLocaleLowerCase("sl")
    .trim()
    .replaceAll("_", " ")
    .replaceAll(/[.,!?;:"'()[\]\-—]/g, "")
    .replaceAll(/\s+/g, " ")
    .trim();
}

export function levenshtein<T>(left: readonly T[], right: readonly T[]): number {
  const previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let leftIndex = 1; leftIndex <= left.length; leftIndex += 1) {
    const current = [leftIndex];
    for (let rightIndex = 1; rightIndex <= right.length; rightIndex += 1) {
      current[rightIndex] = Math.min(
        (previous[rightIndex] ?? 0) + 1,
        (current[rightIndex - 1] ?? 0) + 1,
        (previous[rightIndex - 1] ?? 0) + (left[leftIndex - 1] === right[rightIndex - 1] ? 0 : 1),
      );
    }
    previous.splice(0, previous.length, ...current);
  }
  return previous[right.length] ?? 0;
}

export function calculateWer(reference: string, hypothesis: string): number {
  const left = cleanText(reference).split(" ").filter(Boolean);
  const right = cleanText(hypothesis).split(" ").filter(Boolean);
  return left.length ? levenshtein(left, right) / left.length : right.length ? 1 : 0;
}

export function calculateCer(reference: string, hypothesis: string): number {
  const left = [...cleanText(reference)];
  const right = [...cleanText(hypothesis)];
  return left.length ? levenshtein(left, right) / left.length : right.length ? 1 : 0;
}

export function groundTruthFromFilename(filename: string): string {
  return path
    .parse(filename)
    .name.replace(/^pronunciation_sl_/, "")
    .replace(/__rep\d+$/, "")
    .replaceAll("_", " ")
    .replaceAll(/\s+([.,!?;:])/g, "$1")
    .replaceAll("..", ".")
    .trim();
}

function contentType(filename: string): string {
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".wav") return "audio/wav";
  if (extension === ".mp3") return "audio/mpeg";
  return "audio/ogg";
}

export class SttEvaluationService {
  private readonly gateway: OpenRouterGateway;

  constructor(
    private readonly config: RestConfig,
    private readonly store: StorePort,
    private readonly samplesDirectory = path.resolve("eval/stt_samples"),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.gateway = new OpenRouterGateway(config.openrouter, fetchImpl);
  }

  async createRun(models: SttEvalModel[]): Promise<number> {
    const result = await this.store.query<{ id: number }>(
      "INSERT INTO stt_eval_runs (status, created_at) VALUES ('running', NOW()) RETURNING id",
    );
    const runId = result.rows[0]?.id;
    if (runId === undefined) throw new Error("Failed to create STT evaluation run");
    void this.run(runId, models).catch(async (error: unknown) => {
      await this.store.query(
        "UPDATE stt_eval_runs SET status='failed', completed_at=NOW() WHERE id=$1",
        [runId],
      );
      console.error("STT evaluation failed", error);
    });
    return runId;
  }

  async run(runId: number, models: SttEvalModel[]): Promise<void> {
    const files = (await readdir(this.samplesDirectory))
      .filter((filename) => [".wav", ".mp3", ".ogg"].includes(path.extname(filename).toLowerCase()))
      .sort();
    if (!files.length) throw new Error(`No STT samples found in ${this.samplesDirectory}`);
    const work = models.flatMap((model) => files.map((filename) => ({ ...model, filename })));
    let cursor = 0;
    const workers = Array.from({ length: Math.min(3, work.length) }, async () => {
      while (cursor < work.length) {
        const item = work[cursor];
        cursor += 1;
        if (item) await this.evaluate(runId, item.provider, item.model, item.filename);
      }
    });
    await Promise.all(workers);
    await this.store.query(
      "UPDATE stt_eval_runs SET status='completed', completed_at=NOW() WHERE id=$1",
      [runId],
    );
  }

  async retest(itemId: number): Promise<void> {
    const result = await this.store.query<{
      run_id: number;
      provider: string;
      model: string;
      audio_file: string;
    }>("SELECT run_id, provider, model, audio_file FROM stt_eval_items WHERE id=$1", [itemId]);
    const item = result.rows[0];
    if (!item) throw Object.assign(new Error("STT evaluation item not found"), { statusCode: 404 });
    await this.evaluate(item.run_id, item.provider, item.model, item.audio_file, itemId);
  }

  private async semanticScore(reference: string, hypothesis: string): Promise<number> {
    if (!reference.trim() && !hypothesis.trim()) return 100;
    if (!reference.trim() || !hypothesis.trim()) return 0;
    try {
      const result = await this.gateway.generate({
        purpose: "evaluation",
        messages: [
          {
            role: "user",
            content:
              "Compare these Slovenian sentences for semantic equivalence. Ignore punctuation, casing, spacing, and harmless spelling differences. Return only one integer from 0 to 100.\n\n" +
              `Reference: ${JSON.stringify(reference)}\nHypothesis: ${JSON.stringify(hypothesis)}`,
          },
        ],
      });
      const match = String(result.value).match(/\d+/);
      return Math.max(0, Math.min(100, Number(match?.[0] ?? 0)));
    } catch {
      return 0;
    }
  }

  private async evaluate(
    runId: number,
    providerName: string,
    model: string,
    filename: string,
    existingItemId?: number,
  ): Promise<void> {
    const groundTruth = groundTruthFromFilename(filename);
    let transcription: Transcription | undefined;
    let errorMessage: string | undefined;
    try {
      const audio = new Uint8Array(await readFile(path.join(this.samplesDirectory, filename)));
      transcription = await createSttForModel(
        this.config,
        providerName,
        model,
        this.fetchImpl,
      ).transcribe(
        audio,
        contentType(filename),
        AbortSignal.timeout(this.config.speech.sttTimeoutMs),
      );
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : String(error);
    }
    const values = transcription
      ? [
          transcription.text,
          JSON.stringify(transcription.rawResponse ?? null),
          transcription.latencyMs,
          null,
          "success",
          calculateWer(groundTruth, transcription.text),
          calculateCer(groundTruth, transcription.text),
          await this.semanticScore(groundTruth, transcription.text),
        ]
      : [null, null, null, errorMessage ?? "Unknown evaluation error", "failure", null, null, null];
    if (existingItemId !== undefined) {
      await this.store.query(
        `UPDATE stt_eval_items SET transcription=$2, raw_response=$3::jsonb, latency_ms=$4,
         error_message=$5, status=$6, wer=$7, cer=$8, semantic_score=$9 WHERE id=$1`,
        [existingItemId, ...values],
      );
      return;
    }
    await this.store.query(
      `INSERT INTO stt_eval_items
       (run_id, provider, model, audio_file, ground_truth, transcription, raw_response,
        latency_ms, error_message, status, wer, cer, semantic_score)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13)`,
      [runId, providerName, model, filename, groundTruth, ...values],
    );
  }
}
