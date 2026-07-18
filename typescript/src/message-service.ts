import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "./config.js";
import { OpenRouterGateway } from "./openrouter.js";
import { synthesizeSlovenian } from "./speech.js";
import type { Store } from "./store.js";

const correctionSchema = z.object({
  original: z.string(),
  corrected: z.string(),
  mistakes: z.array(
    z.object({
      span: z.string(),
      fix: z.string(),
      type: z.string(),
      explanation: z.string(),
      severity: z.enum(["critical", "minor"]),
    }),
  ),
});

export type PracticeResponse = {
  correction: z.infer<typeof correctionSchema> | null;
  reply: string;
  reply_audio_base64?: string;
  tts_failed: boolean;
  timings: Record<string, number>;
  integration_errors: Array<{ step: string; error: string; traceback: string }>;
};

type LlmTelemetry = (
  purpose: string,
  result: {
    requestedModel: string;
    actualModel: string;
    usage: {
      promptTokens: number;
      completionTokens: number;
      totalTokens: number;
      cost?: number;
    };
  },
) => Promise<void>;

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error) || "Unknown correction error";
  } catch {
    return "Unknown correction error";
  }
}

function correctionPrompt(
  template: string,
  input: {
    text: string;
    correctionMode: string;
    inputSource: "text" | "voice";
    settings: Awaited<ReturnType<Store["getSettings"]>>;
    history: Array<{ role: string; content: string }>;
  },
): string {
  const previousAssistant = [...input.history]
    .reverse()
    .find((item) => item.role === "assistant")?.content;
  const conversationHistory = input.history.length
    ? input.history
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .join("\n")
    : "(no previous conversation)";
  const punctuationRules =
    input.inputSource === "voice"
      ? "- Input is speech-to-text. Do not flag punctuation or capitalization."
      : "- This is conversational chat. Do not flag optional terminal punctuation or capitalization.";
  const sttRules =
    input.inputSource === "voice"
      ? "- Do not flag a plausibly misheard word unless it clearly changes meaning in context."
      : "";
  const explanationLanguage = input.settings.explanationsInYourLanguage
    ? input.settings.explanationLang
    : "sl";
  const pronouns = input.settings.pronouns ?? "they";
  const pronounsInstruction = `The learner uses ${pronouns} pronouns; apply the corresponding Slovenian gender and agreement when context refers to the learner.`;
  return template
    .replaceAll("{user_message}", input.text)
    .replaceAll("{level}", input.settings.level)
    .replaceAll("{corrections_mode}", input.correctionMode)
    .replaceAll("{explanation_lang}", explanationLanguage)
    .replaceAll("{punctuation_rules}", punctuationRules)
    .replaceAll("{stt_guard_rules}", sttRules)
    .replaceAll("{pronouns_instruction}", pronounsInstruction)
    .replaceAll("{previous_assistant_message}", previousAssistant ?? "(none)")
    .replaceAll("{conversation_history}", conversationHistory);
}

export class MessageService {
  private constructor(
    private readonly config: RestConfig,
    private readonly store: Store,
    private readonly llm: OpenRouterGateway,
    private readonly prompts: Record<"conversation" | "correction" | "opener", string>,
    private readonly fetchImpl: typeof fetch,
    private readonly telemetry: LlmTelemetry,
  ) {}

  static async create(
    config: RestConfig,
    store: Store,
    promptsDirectory = "prompts",
    fetchImpl: typeof fetch = fetch,
    telemetry: LlmTelemetry = () => Promise.resolve(),
  ): Promise<MessageService> {
    const entries = await Promise.all(
      (["conversation", "correction", "opener"] as const).map(
        async (name) =>
          [name, await readFile(join(promptsDirectory, `${name}.txt`), "utf8")] as const,
      ),
    );
    return new MessageService(
      config,
      store,
      new OpenRouterGateway(config.openrouter, fetchImpl),
      Object.fromEntries(entries) as Record<"conversation" | "correction" | "opener", string>,
      fetchImpl,
      telemetry,
    );
  }

  async practice(
    userId: number,
    text: string,
    correctionMode: string,
    inputSource: "text" | "voice" = "text",
  ): Promise<PracticeResponse> {
    const started = performance.now();
    const settings = await this.store.getSettings(userId);
    const history = await this.store.getHistory(userId);
    const prompt = correctionPrompt(this.prompts.correction, {
      text,
      correctionMode,
      inputSource,
      settings,
      history,
    });
    const [correctionResult, conversation] = await Promise.all([
      this.llm
        .generate({
          purpose: "correction",
          messages: [
            {
              role: "system",
              content: prompt,
            },
            { role: "user", content: text },
          ],
          schema: correctionSchema,
        })
        .then((value) => ({ value, error: null }))
        .catch((error: unknown) => ({ value: null, error })),
      this.llm.generate<string>({
        purpose: "conversation",
        messages: [
          {
            role: "system",
            content: `${this.prompts.conversation}\nLevel: ${settings.level}\nTopic: ${settings.sessionTopicText ?? settings.topic}\nPronouns: ${settings.pronouns ?? "unknown"}`,
          },
          ...history.map((item) => ({
            role: item.role as "user" | "assistant",
            content: item.content,
          })),
          { role: "user", content: text },
        ],
      }),
    ]);
    const correction = correctionResult.value;
    if (correctionResult.error) {
      console.error("Correction check failed", {
        userId,
        error: errorMessage(correctionResult.error),
      });
    }
    await Promise.all([
      ...(correction ? [this.telemetry("correction", correction)] : []),
      this.telemetry("conversation", conversation),
    ]);
    await this.store.appendHistory(userId, "user", text);
    await this.store.appendHistory(userId, "assistant", conversation.value);
    let audio: Uint8Array | undefined;
    let ttsFailed = false;
    const ttsStarted = performance.now();
    if (settings.replyMode === "voice") {
      try {
        const speed = 0.9 * ({ slow: 0.9, normal: 1, fast: 1.1 }[settings.voiceSpeed] ?? 1);
        audio = await synthesizeSlovenian(this.config, conversation.value, speed, this.fetchImpl);
      } catch {
        ttsFailed = true;
      }
    }
    await this.store.recordChatTurn({
      userId,
      inputSource,
      userContent: text,
      aiReplyText: conversation.value,
      correction: correction?.value ?? null,
      hasAudio: audio !== undefined,
      createdAt: new Date(),
    });
    return {
      correction: correction?.value ?? null,
      reply: conversation.value,
      ...(audio ? { reply_audio_base64: Buffer.from(audio).toString("base64") } : {}),
      tts_failed: ttsFailed,
      timings: {
        conversation_ms: Math.round(performance.now() - started),
        tts_ms: Math.round(performance.now() - ttsStarted),
      },
      integration_errors: correctionResult.error
        ? [
            {
              step: "correction",
              error: errorMessage(correctionResult.error),
              traceback: "",
            },
          ]
        : [],
    };
  }

  async opener(userId: number): Promise<PracticeResponse> {
    const settings = await this.store.getSettings(userId);
    const result = await this.llm.generate<string>({
      purpose: "conversation",
      messages: [
        {
          role: "system",
          content: `${this.prompts.opener}\nLevel: ${settings.level}\nTopic: ${settings.sessionTopicText ?? settings.topic}`,
        },
      ],
    });
    await this.telemetry("conversation", result);
    await this.store.appendHistory(userId, "assistant", result.value);

    let audio: Uint8Array | undefined;
    let ttsFailed = false;
    const ttsStarted = performance.now();
    if (settings.replyMode === "voice") {
      try {
        const speed = 0.9 * ({ slow: 0.9, normal: 1, fast: 1.1 }[settings.voiceSpeed] ?? 1);
        audio = await synthesizeSlovenian(this.config, result.value, speed, this.fetchImpl);
      } catch {
        ttsFailed = true;
      }
    }

    return {
      correction: null,
      reply: result.value,
      ...(audio ? { reply_audio_base64: Buffer.from(audio).toString("base64") } : {}),
      tts_failed: ttsFailed,
      timings: {
        ...(audio ? { tts_ms: Math.round(performance.now() - ttsStarted) } : {}),
      },
      integration_errors: [],
    };
  }
}
