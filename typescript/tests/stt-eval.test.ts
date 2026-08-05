import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import {
  calculateCer,
  calculateWer,
  groundTruthFromFilename,
  SttEvaluationService,
} from "../src/stt-eval.js";
import type { Store } from "../src/store.js";

const directories: string[] = [];
afterEach(async () =>
  Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true }))),
);

describe("STT evaluation", () => {
  it("restores filename ground truth and error-rate metrics", () => {
    expect(groundTruthFromFilename("pronunciation_sl_danes_je_lepo_vreme.__rep2.wav")).toBe(
      "danes je lepo vreme.",
    );
    expect(calculateWer("danes je lepo vreme", "danes je slabo vreme")).toBe(0.25);
    expect(calculateCer("abc", "adc")).toBeCloseTo(1 / 3);
  });

  it("executes samples and persists measured results", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "slovely-stt-eval-"));
    directories.push(directory);
    await writeFile(path.join(directory, "pronunciation_sl_danes_je_lepo_vreme.wav"), "audio");
    const query = vi.fn().mockResolvedValue({ rows: [], rowCount: 1 });
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          text: "danes je lepo vreme",
          words: [
            { type: "word", logprob: -0.01 },
            { type: "word", logprob: -0.01 },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "google/gemini-2.5-pro",
          choices: [{ message: { content: "100" } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
        }),
      );
    const config = loadConfig({
      DATABASE_URL: "postgresql://localhost/slovely",
      REST_API_TOKEN: "token",
      JWT_SECRET: "0123456789abcdef",
      OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
      ELEVENLABS_API_KEY: "eleven-token",
    });
    const service = new SttEvaluationService(
      config,
      { query } as unknown as StorePort,
      directory,
      fetchMock,
    );
    await service.run(7, [{ provider: "elevenlabs", model: "scribe_v2" }]);
    expect(
      query.mock.calls.some(([sql]) => String(sql).includes("INSERT INTO stt_eval_items")),
    ).toBe(true);
    expect(query).toHaveBeenLastCalledWith(
      "UPDATE stt_eval_runs SET status='completed', completed_at=NOW() WHERE id=$1",
      [7],
    );
  });
});
