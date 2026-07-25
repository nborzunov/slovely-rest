import { emptyLearnerMemory, type LearnerMemory } from "../src/learner-memory.js";
import type { StorePort } from "../src/store.js";
import {
  mergeReliabilityCounts,
  type FinalizeOperationAttemptInput,
  type OperationAttemptInput,
  type ReliabilityFailure,
} from "../src/tracked-operations.js";

export type InMemorySettings = {
  level: string;
  topic: string;
  sessionTopicText: string | null;
  pronouns: string | null;
  replyMode: string;
  voiceSpeed: string;
  explanationsInYourLanguage: boolean;
  explanationLang: string;
  awaitingTopicChangeOpener: boolean;
  correctGuidanceShown: boolean;
  repeatTipGuidanceShown: boolean;
  practiceTurnCount: number;
  lastEncouragementTurn: number;
  learnerMemory: LearnerMemory;
  celebratedMilestones: number[];
  [key: string]: unknown;
};

export type InMemoryOperationAttempt = OperationAttemptInput & {
  id: number;
  createdAt: Date;
};

export type InMemoryChatTurn = {
  userId: number;
  inputSource: string;
  sourcePlatform: string;
  userContent: string;
  aiReplyText: string;
  correction: Record<string, unknown> | null;
  hasAudio: boolean;
  createdAt: Date;
};

export type InMemorySubscription = {
  userId: number;
  provider: string;
  providerId: string;
  status: string;
  expiresAt: Date;
  createdAt: Date;
};

export type InMemoryLearnerPhrase = {
  userId: number;
  phraseText: string;
  translation: string;
  examples: string[];
  localDate: string;
  source: "daily" | "how_to_say";
  query: string | null;
  createdAt: Date;
};

export type InMemoryStoreState = {
  settings: InMemorySettings;
  patterns: Map<string, { occurrenceCount: number; firstExplanation: string | null }>;
  history: { role: "user" | "assistant"; content: string }[];
  operationAttempts: InMemoryOperationAttempt[];
  chatTurns: InMemoryChatTurn[];
  subscriptions: InMemorySubscription[];
  learnerPhrases: InMemoryLearnerPhrase[];
};

export function defaultInMemorySettings(
  overrides: Partial<InMemorySettings> = {},
): InMemorySettings {
  return {
    level: "intermediate",
    topic: "everyday",
    sessionTopicText: null,
    pronouns: "they",
    replyMode: "text",
    voiceSpeed: "normal",
    explanationsInYourLanguage: true,
    explanationLang: "en",
    awaitingTopicChangeOpener: false,
    correctGuidanceShown: false,
    repeatTipGuidanceShown: false,
    practiceTurnCount: 0,
    lastEncouragementTurn: 0,
    learnerMemory: emptyLearnerMemory(),
    celebratedMilestones: [],
    ...overrides,
  };
}

/**
 * In-memory Store adapter for Vitest. Implements Practice Turn / memory / pattern
 * behaviour used by MessageService; other methods throw until filled in.
 * Returns a mutable plain object so tests can replace methods with spies.
 */
export function createInMemoryStore(
  initial: Partial<InMemorySettings> = {},
  overrides: Partial<StorePort> = {},
): { store: StorePort; state: InMemoryStoreState } {
  const state: InMemoryStoreState = {
    settings: defaultInMemorySettings(initial),
    patterns: new Map(),
    history: [],
    operationAttempts: [],
    chatTurns: [],
    subscriptions: [],
    learnerPhrases: [],
  };

  const implemented: Partial<StorePort> = {
    getSettings: async () =>
      ({ ...state.settings }) as Awaited<ReturnType<StorePort["getSettings"]>>,
    getHistory: async () => [...state.history] as Awaited<ReturnType<StorePort["getHistory"]>>,
    recordChatTurn: async (input) => {
      state.chatTurns.push({
        userId: input.userId,
        inputSource: input.inputSource,
        sourcePlatform: input.sourcePlatform ?? "telegram",
        userContent: input.userContent,
        aiReplyText: input.aiReplyText,
        correction: (input.correction as Record<string, unknown> | null) ?? null,
        hasAudio: input.hasAudio,
        createdAt: input.createdAt ?? new Date(),
      });
      if (input.userContent.trim())
        state.history.push({ role: "user", content: input.userContent });
      if (input.aiReplyText.trim())
        state.history.push({ role: "assistant", content: input.aiReplyText });
      return state.chatTurns.length;
    },
    recordAssistantTurn: async (userId, content, sourcePlatform = "telegram") => {
      state.history.push({ role: "assistant", content });
      state.chatTurns.push({
        userId,
        inputSource: "text",
        sourcePlatform,
        userContent: "",
        aiReplyText: content,
        correction: null,
        hasAudio: false,
        createdAt: new Date(),
      });
      return state.chatTurns.length;
    },
    getLatestChatTurn: async () => null,
    listPracticeTurnsForUser: async (userId, limit = 100) =>
      state.chatTurns
        .filter((turn) => turn.userId === userId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .slice(0, limit)
        .map((turn) => ({
          learner_input: turn.userContent,
          correction_summary: turn.correction,
          tutor_reply: turn.aiReplyText,
          voice: turn.inputSource === "voice",
          created_at: turn.createdAt.toISOString(),
        })),
    listHowToSayQueriesForUser: async (userId, limit = 100) => {
      const fromPhrases = state.learnerPhrases
        .filter(
          (phrase) =>
            phrase.userId === userId &&
            phrase.source === "how_to_say" &&
            typeof phrase.query === "string" &&
            phrase.query.length > 0,
        )
        .map((phrase) => ({
          query: phrase.query as string,
          phrase_text: phrase.phraseText,
          translation: phrase.translation,
          created_at: phrase.createdAt.toISOString(),
        }));
      const fromFailures = state.operationAttempts
        .filter(
          (attempt) =>
            attempt.userId === userId &&
            attempt.operation === "how_to_say" &&
            attempt.status === "fail" &&
            typeof attempt.details?.query === "string",
        )
        .map((attempt) => ({
          query: String(attempt.details?.query ?? ""),
          phrase_text:
            typeof attempt.details?.phrase_text === "string" ? attempt.details.phrase_text : "",
          translation:
            typeof attempt.details?.translation === "string" ? attempt.details.translation : "",
          created_at: attempt.createdAt.toISOString(),
        }));
      return [...fromPhrases, ...fromFailures]
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .slice(0, limit);
    },
    recordLearnerPhrase: async (input) => {
      const created: InMemoryLearnerPhrase = {
        userId: input.userId,
        phraseText: input.phraseText,
        translation: input.translation,
        examples: input.examples,
        localDate: input.localDate,
        source: input.source ?? "daily",
        query: input.query ?? null,
        createdAt: new Date(),
      };
      state.learnerPhrases.push(created);
      return {
        id: state.learnerPhrases.length,
        userId: created.userId,
        phraseText: created.phraseText,
        translation: created.translation,
        examples: created.examples,
        feedback: null,
        telegramDelivered: false,
        localDate: created.localDate,
        source: created.source,
        query: created.query,
        createdAt: created.createdAt,
      };
    },
    getOverviewProductPulse: async (days = 7) => {
      const since = Date.now() - days * 86_400_000;
      const turns = state.chatTurns.filter((turn) => turn.createdAt.getTime() >= since);
      const learners = new Set(turns.map((turn) => turn.userId));
      const now = Date.now();
      const active = state.subscriptions.filter(
        (sub) => sub.status === "active" && sub.expiresAt.getTime() > now,
      );
      const created = state.subscriptions.filter((sub) => sub.createdAt.getTime() >= since);
      return {
        recentlyActiveLearners: learners.size,
        practiceTurns: turns.length,
        activeSubscriptions: active.length,
        newSubscriptions: created.length,
      };
    },
    countOpenOperationFailures: async (hours = 24) => {
      const since = Date.now() - hours * 3_600_000;
      return state.operationAttempts.filter(
        (attempt) => attempt.status === "fail" && attempt.createdAt.getTime() >= since,
      ).length;
    },
    patchSettings: async (_userId, patch) => {
      state.settings = { ...state.settings, ...patch };
      return { ...state.settings } as Awaited<ReturnType<StorePort["getSettings"]>>;
    },
    resetCorrectionGuidance: async () => {
      state.settings = {
        ...state.settings,
        correctGuidanceShown: false,
        repeatTipGuidanceShown: false,
      };
      return { ...state.settings } as Awaited<ReturnType<StorePort["getSettings"]>>;
    },
    onPracticeTurnCompleted: async () => undefined,
    resetConversation: async () => {
      const memory = state.settings.learnerMemory;
      state.settings = {
        ...state.settings,
        topic: "everyday",
        sessionTopicText: null,
        awaitingTopicChangeOpener: true,
        learnerMemory: { ...memory, openThreads: [] },
      };
      state.history = [];
      return { ...state.settings } as Awaited<ReturnType<StorePort["getSettings"]>>;
    },
    getPatternOccurrence: async (userId, patternKey, kind) => {
      return state.patterns.get(`${userId}:${kind}:${patternKey}`) ?? null;
    },
    recordPatternOccurrence: async (input) => {
      const key = `${input.userId}:${input.kind}:${input.patternKey}`;
      const existing = state.patterns.get(key);
      if (!existing) {
        const created = {
          occurrenceCount: 1,
          firstExplanation: input.explanation || null,
        };
        state.patterns.set(key, created);
        return created;
      }
      const updated = {
        occurrenceCount: existing.occurrenceCount + 1,
        firstExplanation: existing.firstExplanation ?? (input.explanation || null),
      };
      state.patterns.set(key, updated);
      return updated;
    },
    recordOperationAttempt: async (input) => {
      state.operationAttempts.push({
        ...input,
        id: state.operationAttempts.length + 1,
        createdAt: new Date(),
      });
    },
    finalizeOperationAttempt: async (input: FinalizeOperationAttemptInput) => {
      const patchDetails = input.details ?? {};
      if (input.sessionId) {
        const match = [...state.operationAttempts]
          .reverse()
          .find(
            (attempt) =>
              attempt.operation === input.operation &&
              attempt.status === "started" &&
              attempt.details?.session_id === input.sessionId,
          );
        if (match) {
          match.status = input.status;
          match.errorMessage = input.errorMessage ?? null;
          match.details = { ...(match.details ?? {}), ...patchDetails };
          return;
        }
      }
      state.operationAttempts.push({
        userId: input.userId ?? null,
        operation: input.operation,
        status: input.status,
        errorMessage: input.errorMessage ?? null,
        details: {
          ...patchDetails,
          ...(input.sessionId ? { session_id: input.sessionId } : {}),
        },
        id: state.operationAttempts.length + 1,
        createdAt: new Date(),
      });
    },
    getReliabilitySummary: async (hours = 24) => {
      const since = Date.now() - hours * 3_600_000;
      const counts = new Map<
        string,
        { operation: string; attempts: number; successes: number; failures: number }
      >();
      for (const attempt of state.operationAttempts) {
        if (attempt.createdAt.getTime() < since) continue;
        const current = counts.get(attempt.operation) ?? {
          operation: attempt.operation,
          attempts: 0,
          successes: 0,
          failures: 0,
        };
        current.attempts += 1;
        if (attempt.status === "success") current.successes += 1;
        else if (attempt.status === "fail") current.failures += 1;
        counts.set(attempt.operation, current);
      }
      return mergeReliabilityCounts([...counts.values()]);
    },
    listReliabilityFailures: async (operation, hours = 24, page = 1, limit = 50) => {
      const since = Date.now() - hours * 3_600_000;
      const failures = state.operationAttempts
        .filter(
          (attempt) =>
            attempt.operation === operation &&
            attempt.status === "fail" &&
            attempt.createdAt.getTime() >= since,
        )
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      const start = (page - 1) * limit;
      const pageRows: ReliabilityFailure[] = failures.slice(start, start + limit).map((row) => ({
        id: row.id,
        user_id: row.userId ?? null,
        operation: row.operation,
        error_message: row.errorMessage ?? null,
        details: row.details ?? {},
        created_at: row.createdAt.toISOString(),
      }));
      return { failures: pageRows, total: failures.length };
    },
  };

  const store = {
    ...implemented,
    ...overrides,
  } as StorePort;

  return { store, state };
}
