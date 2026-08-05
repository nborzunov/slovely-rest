import { z } from "zod";
import { describe, expect, it, vi } from "vitest";

import { loadConfig } from "../src/config.js";
import { LlmGatewayError, OpenRouterGateway } from "../src/openrouter.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://localhost/slovely",
  REST_API_TOKEN: "token",
  JWT_SECRET: "0123456789abcdef",
  OPENROUTER_API_KEY: "openrouter-token",
  OPENAI_API_KEY: "openai-token",
  OPENROUTER_MAX_RETRIES: "1",
  ELEVENLABS_API_KEY: "eleven-token",
}).openrouter;

describe("OpenRouterGateway", () => {
  it("routes by purpose and reports actual model and usage", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        model: "provider/actual",
        choices: [{ message: { content: "hello" } }],
        usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.001 },
      }),
    );
    const result = await new OpenRouterGateway(config, fetchMock).generate<string>({
      purpose: "conversation",
      messages: [{ role: "user", content: "Hi" }],
    });
    expect(result.actualModel).toBe("provider/actual");
    expect(result.usage.totalTokens).toBe(3);
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new Error("Expected JSON request body");
    expect(JSON.parse(requestBody)).toMatchObject({
      model: config.models.conversation,
      max_tokens: 8192,
    });
  });

  it("validates structured output", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ model: "model", choices: [{ message: { content: '{"answer":42}' } }] }),
      );
    const result = await new OpenRouterGateway(config, fetchMock).generate({
      purpose: "correction",
      messages: [{ role: "user", content: "Hi" }],
      schema: z.object({ answer: z.number() }),
    });
    expect(result.value.answer).toBe(42);
    const requestBody = fetchMock.mock.calls[0]?.[1]?.body;
    if (typeof requestBody !== "string") throw new Error("Expected JSON request body");
    expect(JSON.parse(requestBody)).toMatchObject({
      reasoning_effort: "low",
      response_format: {
        type: "json_schema",
        json_schema: { name: "correction_output", strict: true },
      },
    });
  });

  it("jointly bounds retries", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("down", { status: 503 }));
    await expect(
      new OpenRouterGateway(config, fetchMock).generate({
        purpose: "phrase",
        messages: [{ role: "user", content: "Hi" }],
      }),
    ).rejects.toBeInstanceOf(LlmGatewayError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps an upstream billing rejection to a gateway response", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response("payment", { status: 402 }));
    const request = new OpenRouterGateway(config, fetchMock).generate({
      purpose: "conversation",
      messages: [{ role: "user", content: "Hi" }],
    });
    await expect(request).rejects.toMatchObject({
      name: "LlmGatewayError",
      kind: "provider",
      retryable: false,
      statusCode: 502,
    });
  });

  it.each([400, 401, 402])("does not retry permanent provider status %i", async (status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response("rejected", { status }));
    await expect(
      new OpenRouterGateway(config, fetchMock).generate({
        purpose: "conversation",
        messages: [{ role: "user", content: "Hi" }],
      }),
    ).rejects.toMatchObject({ name: "LlmGatewayError", retryable: false, statusCode: 502 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([429, 500, 503])(
    "retries transient provider status %i within the bound",
    async (status) => {
      const fetchMock = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("temporary", { status }));
      await expect(
        new OpenRouterGateway(config, fetchMock).generate({
          purpose: "conversation",
          messages: [{ role: "user", content: "Hi" }],
        }),
      ).rejects.toMatchObject({ name: "LlmGatewayError", retryable: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("rejects malformed successful provider output", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [] }));
    await expect(
      new OpenRouterGateway(config, fetchMock).generate({
        purpose: "conversation",
        messages: [{ role: "user", content: "Hi" }],
      }),
    ).rejects.toMatchObject({ name: "LlmGatewayError" });
  });

  it("surfaces provider error envelopes that arrive with HTTP 200", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(
          Response.json({ error: { message: "Provider returned error", code: 502 } }),
        ),
      );
    const error = await new OpenRouterGateway(config, fetchMock)
      .generate({
        purpose: "correction",
        messages: [{ role: "user", content: "Hi" }],
        schema: z.object({ answer: z.number() }),
      })
      .then(
        () => {
          throw new Error("expected failure");
        },
        (value: unknown) => value,
      );
    expect(error).toBeInstanceOf(LlmGatewayError);
    expect(error).toMatchObject({ name: "LlmGatewayError", retryable: true });
    expect(String(error)).toContain("Provider returned error");
  });

  it("retries a structured response truncated by its token budget", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json({
          model: "model",
          choices: [{ finish_reason: "length", message: { content: '{"answer":' } }],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          model: "model",
          choices: [{ finish_reason: "stop", message: { content: '{"answer":42}' } }],
        }),
      );
    await expect(
      new OpenRouterGateway(config, fetchMock).generate({
        purpose: "correction",
        messages: [{ role: "user", content: "Hi" }],
        schema: z.object({ answer: z.number() }),
      }),
    ).resolves.toMatchObject({ value: { answer: 42 } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
