import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import type { RestConfig } from "./config.js";
import {
  patternKeyFor,
  presentExplanation,
  type CorrectionDisplay,
  type PresentedCorrection,
} from "./correction-presentation.js";
import { reconcileCorrection } from "./correction-reconcile.js";
import {
  allowExplicitMemoryCallback,
  formatLearnerMemoryForPrompt,
  mergeLearnerMemoryUpdate,
  type LearnerMemory,
  type OpenThread,
} from "./learner-memory.js";
import { OpenRouterGateway, type LlmResult } from "./openrouter.js";
import {
  encouragementAllowed,
  milestonePromptInstruction,
  milestoneToCelebrate,
  parseCelebratedMilestones,
  type PracticeMilestone,
} from "./practice-milestones.js";
import { synthesizeSlovenian } from "./speech.js";
import { parseLearnerMemory, type StorePort } from "./store.js";
import { displayTopic, topicDescription } from "./topics.js";

const fluencyTipSchema = z
  .object({
    span: z.string(),
    suggestion: z.string(),
    explanation: z.string(),
    pattern: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const conversationSchema = z.object({
  draft: z.string(),
  analysis: z.string(),
  reply: z.string(),
});

const correctionSchema = z.object({
  analysis: z.string(),
  original: z.string(),
  corrected: z.string(),
  score: z.number().min(1).max(10).optional(),
  mistakes: z.array(
    z.object({
      span: z.string(),
      fix: z.string(),
      type: z.string(),
      explanation: z.string(),
      severity: z.enum(["critical", "minor"]),
      pattern: z.string().nullable().optional(),
    }),
  ),
  fluency_tip: fluencyTipSchema,
});

const CORRECTION_HISTORY_ITEMS = 4;
const CORRECTION_HISTORY_ENTRY_CHARS = 500;
const CORRECTION_PREVIOUS_ASSISTANT_CHARS = 700;

export type PracticeResponse = {
  correction: PresentedCorrection | null;
  correction_display: CorrectionDisplay;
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

function pronounsInstruction(pronouns: string | null): string {
  const value = pronouns ?? "they";
  return `The learner uses ${value} pronouns; apply the corresponding Slovenian gender and agreement when context refers to the learner.`;
}

function compactPromptText(value: string, maxChars: number): string {
  const compacted = value.trim().replaceAll(/\s+/g, " ");
  if (compacted.length <= maxChars) return compacted;
  return `${compacted.slice(0, maxChars - 3).trimEnd()}...`;
}

function correctionPrompt(
  template: string,
  input: {
    text: string;
    inputSource: "text" | "voice";
    settings: Awaited<ReturnType<StorePort["getSettings"]>>;
    history: Array<{ role: string; content: string }>;
  },
): string {
  let previousAssistantIndex = -1;
  for (let index = input.history.length - 1; index >= 0; index -= 1) {
    if (input.history[index]?.role === "assistant") {
      previousAssistantIndex = index;
      break;
    }
  }
  const previousAssistant =
    previousAssistantIndex >= 0 ? input.history[previousAssistantIndex]?.content : undefined;
  const contextHistory =
    previousAssistantIndex >= 0 ? input.history.slice(0, previousAssistantIndex) : input.history;
  const recentHistory = contextHistory.slice(-CORRECTION_HISTORY_ITEMS);
  const conversationHistory = recentHistory.length
    ? recentHistory
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .map((line) => compactPromptText(line, CORRECTION_HISTORY_ENTRY_CHARS))
        .join("\n")
    : "(no previous conversation)";
  const punctuationRules =
    input.inputSource === "voice"
      ? "- Input is speech-to-text. Do not flag punctuation or capitalization."
      : "- This is conversational chat. Do not flag optional terminal punctuation or capitalization.";
  const sttRules =
    input.inputSource === "voice"
      ? "- Do not flag a plausibly misheard word unless it clearly changes meaning in context.\n- Never make pronunciation, intonation, acoustic fluency, speaking-speed, pause, or STT-confidence claims."
      : "";
  const explanationLanguage = input.settings.explanationsInYourLanguage
    ? input.settings.explanationLang
    : "sl";
  return template
    .replaceAll("{level}", input.settings.level)
    .replaceAll("{corrections_mode}", "comprehensive")
    .replaceAll("{explanation_lang}", explanationLanguage)
    .replaceAll("{punctuation_rules}", punctuationRules)
    .replaceAll("{stt_guard_rules}", sttRules)
    .replaceAll("{pronouns_instruction}", pronounsInstruction(input.settings.pronouns))
    .replaceAll(
      "{previous_assistant_message}",
      previousAssistant
        ? compactPromptText(previousAssistant, CORRECTION_PREVIOUS_ASSISTANT_CHARS)
        : "(none)",
    )
    .replaceAll("{conversation_history}", conversationHistory);
}

const memoryUpdateSchema = z.object({
  interests: z.array(z.string()).default([]),
  goals: z.array(z.string()).default([]),
  situations: z.array(z.string()).default([]),
  personal_facts: z.array(z.string()).default([]),
  remove_personal_facts: z.array(z.string()).default([]),
  open_threads: z
    .array(
      z.object({
        summary: z.string(),
        updated_at: z.string().optional(),
      }),
    )
    .default([]),
});

function conversationPrompt(
  template: string,
  input: {
    settings: Awaited<ReturnType<StorePort["getSettings"]>>;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
    encouragementAllowed: boolean;
    learnerMemory: LearnerMemory;
    allowExplicitMemoryCallback: boolean;
    milestoneInstruction: string | null;
  },
): string {
  const topic = displayTopic(input.settings.topic, input.settings.sessionTopicText);
  const history = input.history.length
    ? input.history
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .join("\n")
    : "(no previous conversation)";
  const encouragementPolicy = input.milestoneInstruction
    ? `- Do NOT include separate encouragement or praise this turn; the Practice Milestone line is this turn's encouragement.`
    : input.encouragementAllowed
      ? `- You MAY include at most one short earned encouragement this turn if the learner showed real progress (fixed a prior pattern, used a natural expression, wrote a noticeably stronger reply, or returned after absence). Keep it to one short sentence and do not replace the continuation hook. Never use empty praise like "Great job!".`
      : `- Do NOT include encouragement or praise this turn.`;
  const milestonePolicy = input.milestoneInstruction
    ? `- ${input.milestoneInstruction}`
    : `- No Practice Milestone this turn.`;
  return template
    .replaceAll("{level}", input.settings.level)
    .replaceAll("{topic}", topic)
    .replaceAll(
      "{topic_description}",
      topicDescription(input.settings.topic, input.settings.sessionTopicText),
    )
    .replaceAll("{pronouns_instruction}", pronounsInstruction(input.settings.pronouns))
    .replaceAll("{history}", history)
    .replaceAll("{encouragement_policy}", encouragementPolicy)
    .replaceAll("{milestone_policy}", milestonePolicy)
    .replaceAll(
      "{learner_memory}",
      formatLearnerMemoryForPrompt(input.learnerMemory, {
        allowExplicitCallback: input.allowExplicitMemoryCallback,
      }),
    );
}

function memoryExtractPrompt(
  template: string,
  input: {
    memory: LearnerMemory;
    history: Array<{ role: string; content: string }>;
    userMessage: string;
  },
): string {
  const history = input.history.length
    ? input.history
        .map((item) => `${item.role === "assistant" ? "ASSISTANT" : "LEARNER"}: ${item.content}`)
        .join("\n")
    : "(no previous conversation)";
  return template
    .replaceAll("{current_memory}", JSON.stringify(input.memory))
    .replaceAll("{history}", history);
}

function openerPrompt(
  template: string,
  settings: Awaited<ReturnType<StorePort["getSettings"]>>,
  learnerMemory: LearnerMemory,
): string {
  const topic = displayTopic(settings.topic, settings.sessionTopicText);
  return template
    .replaceAll("{level}", settings.level)
    .replaceAll("{topic}", topic)
    .replaceAll("{topic_description}", topicDescription(settings.topic, settings.sessionTopicText))
    .replaceAll("{pronouns_instruction}", pronounsInstruction(settings.pronouns))
    .replaceAll(
      "{learner_memory}",
      formatLearnerMemoryForPrompt(learnerMemory, { allowExplicitCallback: false }),
    );
}

function normalizeCorrection(
  value: z.infer<typeof correctionSchema> | null,
): z.infer<typeof correctionSchema> | null {
  if (!value) return null;
  return {
    ...reconcileCorrection({
      ...value,
      fluency_tip: value.fluency_tip ?? null,
    }),
    analysis: value.analysis,
  };
}

export class MessageService {
  private constructor(
    private readonly config: RestConfig,
    private readonly store: StorePort,
    private readonly llm: OpenRouterGateway,
    private readonly prompts: Record<
      "conversation" | "correction" | "opener" | "memory_extract",
      string
    >,
    private readonly fetchImpl: typeof fetch,
    private readonly telemetry: LlmTelemetry,
  ) {}

  static async create(
    config: RestConfig,
    store: StorePort,
    promptsDirectory = "prompts",
    fetchImpl: typeof fetch = fetch,
    telemetry: LlmTelemetry = () => Promise.resolve(),
  ): Promise<MessageService> {
    const entries = await Promise.all(
      (["conversation", "correction", "opener", "memory_extract"] as const).map(
        async (name) =>
          [name, await readFile(join(promptsDirectory, `${name}.txt`), "utf8")] as const,
      ),
    );
    return new MessageService(
      config,
      store,
      new OpenRouterGateway(config.openrouter, fetchImpl),
      Object.fromEntries(entries) as Record<
        "conversation" | "correction" | "opener" | "memory_extract",
        string
      >,
      fetchImpl,
      telemetry,
    );
  }

  private async presentCorrection(
    userId: number,
    raw: z.infer<typeof correctionSchema>,
    settings: Awaited<ReturnType<StorePort["getSettings"]>>
  ): Promise<{
    correction: PresentedCorrection | null;
    correctionDisplay: CorrectionDisplay;
    guidancePatch: Partial<{
      correctGuidanceShown: boolean;
      repeatTipGuidanceShown: boolean;
    }>;
  }> {
    const mistakes = raw.mistakes ?? [];
    const fluencyTip = raw.fluency_tip ?? null;
    const hasMistakes = mistakes.length > 0;
    const hasFluencyTip = fluencyTip !== null;
    const guidancePatch: Partial<{
      correctGuidanceShown: boolean;
      repeatTipGuidanceShown: boolean;
    }> = {};

    if (!hasMistakes && !hasFluencyTip) {
      if (!settings.correctGuidanceShown) {
        guidancePatch.correctGuidanceShown = true;
      }
      return {
        correction: {
          original: raw.original,
          corrected: raw.corrected,
          score: raw.score,
          mistakes: [],
          fluency_tip: null,
          show_repeat_tip: false,
        },
        correctionDisplay: "card",
        guidancePatch,
      };
    }

    const presentedMistakes = [];
    for (const mistake of mistakes) {
      const patternKey = patternKeyFor("mistake", mistake);
      const recorded = await this.store.recordPatternOccurrence({
        userId,
        patternKey,
        kind: "mistake",
        explanation: mistake.explanation,
      });
      presentedMistakes.push({
        ...mistake,
        pattern: patternKey,
        explanation: presentExplanation(
          recorded.occurrenceCount,
          mistake.explanation,
          recorded.firstExplanation,
          mistake.type === "spelling" || mistake.type === "word_choice"
        ),
      });
    }

    let presentedFluency: PresentedCorrection["fluency_tip"] = null;
    if (fluencyTip) {
      const patternKey = patternKeyFor("fluency", fluencyTip);
      const recorded = await this.store.recordPatternOccurrence({
        userId,
        patternKey,
        kind: "fluency",
        explanation: fluencyTip.explanation,
      });
      presentedFluency = {
        ...fluencyTip,
        pattern: patternKey,
        explanation: presentExplanation(
          recorded.occurrenceCount,
          fluencyTip.explanation,
          recorded.firstExplanation,
        ),
      };
    }

    const showRepeatTip = !settings.repeatTipGuidanceShown;
    if (showRepeatTip) guidancePatch.repeatTipGuidanceShown = true;

    return {
      correction: {
        original: raw.original,
        corrected: raw.corrected,
        score: raw.score,
        mistakes: presentedMistakes,
        fluency_tip: presentedFluency,
        show_repeat_tip: showRepeatTip,
      },
      correctionDisplay: "card",
      guidancePatch,
    };
  }

  async practice(
    userId: number,
    text: string,
    inputSource: "text" | "voice" = "text",
    sourcePlatform: "telegram" | "web" = "telegram",
  ): Promise<PracticeResponse> {
    const started = performance.now();
    let settings = await this.store.getSettings(userId);
    if (settings.awaitingTopicChangeOpener) {
      settings = await this.store.patchSettings(userId, {
        awaitingTopicChangeOpener: false,
        topic: settings.sessionTopicText ? settings.topic : "everyday",
        ...(settings.sessionTopicText ? {} : { sessionTopicText: null }),
      });
    }
    const history = await this.store.getHistory(userId);
    const learnerMemory = parseLearnerMemory(settings.learnerMemory);
    const celebrated = parseCelebratedMilestones(settings.celebratedMilestones);
    const nextTurnCount = (settings.practiceTurnCount ?? 0) + 1;
    const milestone = milestoneToCelebrate(nextTurnCount, celebrated);
    const milestoneInstruction = milestone ? milestonePromptInstruction(milestone) : null;
    const allowEncouragement =
      milestone === null &&
      encouragementAllowed(nextTurnCount, settings.lastEncouragementTurn ?? 0);
    const allowMemoryCallback = allowExplicitMemoryCallback({
      memory: learnerMemory,
      userMessage: text,
      recentHistory: history,
    });
    const prompt = correctionPrompt(this.prompts.correction, {
      text,
      inputSource,
      settings,
      history,
    });
    const conversationSystem = conversationPrompt(this.prompts.conversation, {
      settings,
      history,
      userMessage: text,
      encouragementAllowed: allowEncouragement,
      learnerMemory,
      allowExplicitMemoryCallback: allowMemoryCallback,
      milestoneInstruction,
    });
    const [correctionResult, conversationResult] = await Promise.all([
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
        .then((value) => ({ value, error: null as unknown }))
        .catch((error: unknown) => ({ value: null, error })),
      this.llm
        .generate({
          purpose: "conversation",
          messages: [
            {
              role: "system",
              content: conversationSystem,
            },
            ...history.map((item) => ({
              role: item.role,
              content: item.content,
            })),
            { role: "user", content: text },
          ],
          schema: conversationSchema,
        })
        .then((res) => ({ value: { ...res, value: res.value.reply }, error: null as unknown }))
        .catch((error: unknown) => ({ value: null, error })),
    ]);
    const rawCorrection = normalizeCorrection(correctionResult.value?.value ?? null);
    const correctionFailed = Boolean(correctionResult.error) || !rawCorrection;
    await this.store.recordOperationAttempt({
      userId,
      operation: "correction",
      status: correctionFailed ? "fail" : "success",
      ...(correctionFailed
        ? {
            errorMessage: correctionResult.error
              ? errorMessage(correctionResult.error)
              : "Correction produced no usable output",
          }
        : {}),
    });
    if (correctionResult.error) {
      console.error(
        `Correction check failed for user ${userId}: ${errorMessage(correctionResult.error)}`,
      );
    }
    if (conversationResult.error || !conversationResult.value) {
      await this.store.recordOperationAttempt({
        userId,
        operation: "conversation",
        status: "fail",
        errorMessage: conversationResult.error
          ? errorMessage(conversationResult.error)
          : "Conversation produced no usable output",
      });
      throw conversationResult.error instanceof Error
        ? conversationResult.error
        : new Error("Conversation produced no usable output");
    }
    const conversation = conversationResult.value;
    await this.store.recordOperationAttempt({
      userId,
      operation: "conversation",
      status: "success",
    });
    await Promise.all([
      ...(correctionResult.value ? [this.telemetry("correction", correctionResult.value)] : []),
      this.telemetry("conversation", conversation),
    ]);

    let presented: PresentedCorrection | null = null;
    let correctionDisplay: CorrectionDisplay = "unavailable";
    const settingsPatch: Partial<{
      correctGuidanceShown: boolean;
      repeatTipGuidanceShown: boolean;
      practiceTurnCount: number;
      lastEncouragementTurn: number;
      celebratedMilestones: PracticeMilestone[];
      learnerMemory: LearnerMemory;
    }> = {
      practiceTurnCount: nextTurnCount,
      ...(allowEncouragement || milestone !== null ? { lastEncouragementTurn: nextTurnCount } : {}),
      ...(milestone ? { celebratedMilestones: [...celebrated, milestone] } : {}),
    };

    if (correctionResult.error || !rawCorrection) {
      correctionDisplay = "unavailable";
      presented = null;
    } else {
      const result = await this.presentCorrection(userId, rawCorrection, settings);
      presented = result.correction;
      correctionDisplay = result.correctionDisplay;
      Object.assign(settingsPatch, result.guidancePatch);
    }

    const updatedMemory = await this.extractLearnerMemoryUpdate(learnerMemory, history, text);
    if (updatedMemory) settingsPatch.learnerMemory = updatedMemory;

    await this.store.patchSettings(userId, settingsPatch);
    await this.store.onPracticeTurnCompleted(userId);
    let audio: Uint8Array | undefined;
    let ttsFailed = false;
    const ttsStarted = performance.now();
    if (settings.replyMode === "voice") {
      try {
        const speed = { slow: 0.9, normal: 1, fast: 1.1 }[settings.voiceSpeed] ?? 1;
        audio = await synthesizeSlovenian(this.config, conversation.value, speed, this.fetchImpl);
      } catch (error) {
        ttsFailed = true;
        await this.store.recordOperationAttempt({
          userId,
          operation: "tts",
          status: "fail",
          errorMessage: errorMessage(error),
        });
      }
      if (!ttsFailed) {
        await this.store.recordOperationAttempt({
          userId,
          operation: "tts",
          status: audio ? "success" : "fail",
          ...(audio ? {} : { errorMessage: "TTS produced no audio" }),
        });
      }
    }
    await this.store.recordChatTurn({
      userId,
      inputSource,
      userContent: text,
      aiReplyText: conversation.value,
      correction: presented,
      hasAudio: audio !== undefined,
      sourcePlatform,
      createdAt: new Date(),
    });
    return {
      correction: presented,
      correction_display: correctionDisplay,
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

  async opener(
    userId: number,
    sourcePlatform: "telegram" | "web" = "telegram",
  ): Promise<PracticeResponse> {
    const settings = await this.store.getSettings(userId);
    if (settings.awaitingTopicChangeOpener) {
      await this.store.patchSettings(userId, { awaitingTopicChangeOpener: false });
    }
    const learnerMemory = parseLearnerMemory(settings.learnerMemory);
    let result: LlmResult<string>;
    try {
      result = await this.llm.generate<string>({
        purpose: "conversation",
        messages: [
          {
            role: "system",
            content: openerPrompt(this.prompts.opener, settings, learnerMemory),
          },
        ],
      });
    } catch (error) {
      await this.store.recordOperationAttempt({
        userId,
        operation: "opener",
        status: "fail",
        errorMessage: errorMessage(error),
      });
      throw error;
    }
    if (!result.value?.trim()) {
      await this.store.recordOperationAttempt({
        userId,
        operation: "opener",
        status: "fail",
        errorMessage: "Opener produced no usable output",
      });
      throw new Error("Opener produced no usable output");
    }
    await this.store.recordOperationAttempt({
      userId,
      operation: "opener",
      status: "success",
    });
    await this.telemetry("conversation", result);
    await this.store.recordAssistantTurn(userId, result.value, sourcePlatform);

    let audio: Uint8Array | undefined;
    let ttsFailed = false;
    const ttsStarted = performance.now();
    if (settings.replyMode === "voice") {
      try {
        const speed = { slow: 0.9, normal: 1, fast: 1.1 }[settings.voiceSpeed] ?? 1;
        audio = await synthesizeSlovenian(this.config, result.value, speed, this.fetchImpl);
      } catch (error) {
        ttsFailed = true;
        await this.store.recordOperationAttempt({
          userId,
          operation: "tts",
          status: "fail",
          errorMessage: errorMessage(error),
        });
      }
      if (!ttsFailed) {
        await this.store.recordOperationAttempt({
          userId,
          operation: "tts",
          status: audio ? "success" : "fail",
          ...(audio ? {} : { errorMessage: "TTS produced no audio" }),
        });
      }
    }

    return {
      correction: null,
      correction_display: "none",
      reply: result.value,
      ...(audio ? { reply_audio_base64: Buffer.from(audio).toString("base64") } : {}),
      tts_failed: ttsFailed,
      timings: {
        ...(audio || ttsFailed ? { tts_ms: Math.round(performance.now() - ttsStarted) } : {}),
      },
      integration_errors: [],
    };
  }

  private async extractLearnerMemoryUpdate(
    current: LearnerMemory,
    history: Array<{ role: string; content: string }>,
    userMessage: string,
  ): Promise<LearnerMemory | null> {
    try {
      const extracted = await this.llm.generate({
        purpose: "conversation",
        messages: [
          {
            role: "system",
            content: memoryExtractPrompt(this.prompts.memory_extract, {
              memory: current,
              history,
              userMessage,
            }),
          },
          { role: "user", content: userMessage },
        ],
        schema: memoryUpdateSchema,
      });
      await this.telemetry("memory_extract", extracted);
      const now = new Date().toISOString();
      const openThreads: OpenThread[] | undefined =
        extracted.value.open_threads.length > 0
          ? extracted.value.open_threads.map((thread) => ({
              summary: thread.summary,
              updatedAt: thread.updated_at?.trim() || now,
            }))
          : undefined;
      const next = mergeLearnerMemoryUpdate(current, {
        interests: extracted.value.interests,
        goals: extracted.value.goals,
        situations: extracted.value.situations,
        personalFacts: extracted.value.personal_facts,
        removePersonalFacts: extracted.value.remove_personal_facts,
        ...(openThreads ? { openThreads } : {}),
      });
      return next;
    } catch {
      return null;
    }
  }
}
