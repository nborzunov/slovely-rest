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
});

describe("PhraseService", () => {
  it("routes both phrase passes through OpenRouter and persists the selection", async () => {
    const query = vi
      .fn<Store["query"]>()
      .mockResolvedValueOnce({ rows: [{ phrase_text: "Star phrase" }], rowCount: 1 } as never)
      .mockResolvedValueOnce({
        rows: [
          {
            id: 4,
            phrase_text: "Imeti polne roke dela",
            translation: "To have one's hands full",
            examples: ["A", "B"],
            date_sent: new Date(),
            useful_count: 0,
            not_useful_count: 0,
            telegram_broadcasted: false,
          },
        ],
        rowCount: 1,
      } as never);
    const store = { query } as unknown as Store;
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
                  phrase: "Imeti polne roke dela",
                  translation: "To have one's hands full",
                  examples: ["A", "B"],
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
    await expect(service.generate()).resolves.toMatchObject({ id: 4 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const call of fetchMock.mock.calls) {
      const requestBody = call[1]?.body;
      if (typeof requestBody !== "string") throw new Error("Expected JSON request body");
      const body = z
        .object({ model: z.string() })
        .passthrough()
        .parse(JSON.parse(requestBody) as unknown);
      expect(body.model).toBe(config.openrouter.models.phrase);
    }
    expect(query.mock.calls[1]?.[1]).toEqual([
      "Imeti polne roke dela",
      "To have one's hands full",
      JSON.stringify(["A", "B"]),
    ]);
    await expect(
      readFile(new URL("../../prompts/phrase_generate.txt", import.meta.url)),
    ).resolves.toBeTruthy();
  });
});
