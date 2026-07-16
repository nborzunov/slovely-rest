import { z, type ZodType } from "zod";

import type { RestConfig } from "./config.js";

export type LlmPurpose = "conversation" | "correction" | "phrase" | "evaluation";
export type LlmUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cost?: number;
};
export type LlmResult<T> = {
  value: T;
  requestedModel: string;
  actualModel: string;
  usage: LlmUsage;
};

const responseSchema = z.object({
  model: z.string(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        message: z.object({ content: z.string() }),
      }),
    )
    .min(1),
  usage: z
    .object({
      prompt_tokens: z.number().int().default(0),
      completion_tokens: z.number().int().default(0),
      total_tokens: z.number().int().default(0),
      cost: z.number().optional(),
    })
    .default({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }),
});

export class LlmGatewayError extends Error {
  readonly statusCode: number;

  constructor(
    message: string,
    readonly kind: "timeout" | "rate_limit" | "provider" | "validation" | "configuration",
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "LlmGatewayError";
    this.statusCode =
      kind === "timeout" || kind === "rate_limit"
        ? 503
        : kind === "provider" || kind === "validation"
          ? 502
          : 500;
  }
}

export class OpenRouterGateway {
  constructor(
    private readonly config: RestConfig["openrouter"],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async generate<T>(input: {
    purpose: LlmPurpose;
    messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
    schema?: ZodType<T>;
    model?: string;
    deadlineMs?: number;
  }): Promise<LlmResult<T extends string ? string : T>> {
    const requestedModel =
      input.model ?? this.config.models[input.purpose] ?? this.config.defaultModel;
    const deadline = Date.now() + (input.deadlineMs ?? this.config.timeoutMs);
    let lastError: LlmGatewayError | undefined;
    for (let attempt = 0; attempt <= this.config.maxRetries; attempt += 1) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw new LlmGatewayError("LLM deadline exceeded", "timeout", true);
      try {
        return await this.request(input, requestedModel, remaining);
      } catch (error) {
        lastError = normalizeError(error);
        if (!lastError.retryable || attempt === this.config.maxRetries) throw lastError;
      }
    }
    throw lastError ?? new LlmGatewayError("OpenRouter request failed", "provider", false);
  }

  private async request<T>(
    input: {
      purpose: LlmPurpose;
      messages: Array<{ role: "system" | "user" | "assistant"; content: string }>;
      schema?: ZodType<T>;
    },
    model: string,
    timeoutMs: number,
  ): Promise<LlmResult<T extends string ? string : T>> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await this.fetchImpl(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          "Content-Type": "application/json",
        },
        signal: controller.signal,
        body: JSON.stringify({
          model,
          messages: input.messages,
          max_tokens: this.config.maxTokens,
          ...(input.schema
            ? {
                response_format: {
                  type: "json_schema",
                  json_schema: {
                    name: `${input.purpose}_output`,
                    strict: true,
                    schema: z.toJSONSchema(input.schema),
                  },
                },
                reasoning_effort: "low",
              }
            : {}),
          provider: {
            allow_fallbacks: this.config.allowFallbacks,
            ...(this.config.allowedProviders.length ? { only: this.config.allowedProviders } : {}),
            ...(this.config.requireZdr ? { zdr: true } : {}),
          },
        }),
      });
      if (!response.ok) {
        throw new LlmGatewayError(
          `OpenRouter returned ${response.status}`,
          response.status === 429 ? "rate_limit" : "provider",
          response.status === 408 || response.status === 429 || response.status >= 500,
        );
      }
      const parsed = responseSchema.parse(await response.json());
      if (parsed.choices[0]?.finish_reason === "length") {
        throw new LlmGatewayError(
          "Structured output exceeded its token budget",
          "validation",
          true,
        );
      }
      const content = parsed.choices[0]?.message.content ?? "";
      let value: unknown = content;
      if (input.schema) {
        try {
          value = input.schema.parse(JSON.parse(content));
        } catch (error) {
          throw new LlmGatewayError(
            `Invalid structured output: ${String(error)}`,
            "validation",
            true,
          );
        }
      }
      return {
        value: value as T extends string ? string : T,
        requestedModel: model,
        actualModel: parsed.model,
        usage: {
          promptTokens: parsed.usage.prompt_tokens,
          completionTokens: parsed.usage.completion_tokens,
          totalTokens: parsed.usage.total_tokens,
          ...(parsed.usage.cost === undefined ? {} : { cost: parsed.usage.cost }),
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}

function normalizeError(error: unknown): LlmGatewayError {
  if (error instanceof LlmGatewayError) return error;
  if (error instanceof DOMException && error.name === "AbortError") {
    return new LlmGatewayError("OpenRouter request timed out", "timeout", true);
  }
  return new LlmGatewayError(String(error), "provider", true);
}
