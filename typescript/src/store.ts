import { and, asc, desc, eq } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import {
  clearOpenThreads,
  compactLearnerMemory,
  emptyLearnerMemory,
  type LearnerMemory,
} from "./learner-memory.js";
import {
  emptyPromptsSent,
  endInactivityEpisodeOnPracticeTurn,
  type LifecyclePromptType,
  type LifecyclePromptsSent,
} from "./lifecycle-decision.js";
import type { LifecycleBubble } from "./lifecycle-package.js";
import {
  chatTurns,
  learnerDailyPhrases,
  learnerLifecycleState,
  learnerPatternOccurrences,
  lifecycleOutreachPackages,
  operationAttempts,
  phraseOfTheDay,
  userIdentities,
  users,
  userSettings,
  voiceReplyTranscriptions,
} from "./schema.js";
import {
  mergeReliabilityCounts,
  type FinalizeOperationAttemptInput,
  type OperationAttemptInput,
  type ReliabilityFailure,
  type ReliabilityOperationSummary,
} from "./tracked-operations.js";

export { parseCelebratedMilestones } from "./practice-milestones.js";

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string");
}

export function parseLearnerMemory(value: unknown): LearnerMemory {
  if (!value || typeof value !== "object") return emptyLearnerMemory();
  const record = value as Record<string, unknown>;
  const openThreadsRaw = Array.isArray(record.openThreads) ? record.openThreads : [];
  return compactLearnerMemory({
    interests: asStringArray(record.interests),
    goals: asStringArray(record.goals),
    situations: asStringArray(record.situations),
    personalFacts: asStringArray(record.personalFacts),
    openThreads: openThreadsRaw
      .filter((item): item is { summary: string; updatedAt: string } => {
        if (!item || typeof item !== "object") return false;
        const thread = item as Record<string, unknown>;
        return typeof thread.summary === "string" && typeof thread.updatedAt === "string";
      })
      .map((thread) => ({ summary: thread.summary, updatedAt: thread.updatedAt })),
  });
}

export type PracticeTurnDebug = {
  learner_input: string;
  correction_summary: Record<string, unknown> | null;
  tutor_reply: string;
  voice: boolean;
  created_at: string;
};

export type HowToSayQueryDebug = {
  query: string;
  phrase_text: string;
  translation: string;
  created_at: string;
};

/** Public Store surface — Postgres and in-memory adapters satisfy this seam. */
export type StorePort = {
  [K in keyof Store as Store[K] extends (...args: never[]) => unknown ? K : never]: Store[K];
};

export class Store {
  constructor(
    private readonly db: NodePgDatabase,
    private readonly pool: Pool,
    private readonly historyLimit = 20,
  ) {}

  async getOrCreateIdentity(
    provider: string,
    providerId: string,
    profile: { username?: string; firstName?: string } = {},
  ): Promise<number> {
    return this.db.transaction(async (tx) => {
      const existing = await tx
        .select({ userId: userIdentities.userId })
        .from(userIdentities)
        .where(
          and(eq(userIdentities.provider, provider), eq(userIdentities.providerId, providerId)),
        )
        .limit(1);
      if (existing[0]) return existing[0].userId;
      const created = await tx
        .insert(users)
        .values({
          username: profile.username ?? null,
          firstName: profile.firstName ?? null,
          firstSeenAt: new Date(),
          lastSeenAt: new Date(),
        })
        .returning({ id: users.id });
      const userId = created[0]?.id;
      if (userId === undefined) throw new Error("Failed to create user");
      await tx.insert(userIdentities).values({
        userId,
        provider,
        providerId,
        providerMeta: profile,
        createdAt: new Date(),
      });
      return userId;
    });
  }

  async getSettings(userId: number) {
    const existing = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    if (existing[0]) return existing[0];
    const created = await this.db
      .insert(userSettings)
      .values({
        userId,
        level: "intermediate",
        topic: "everyday",
        uiLang: "en",
        explanationLang: "en",
      })
      .onConflictDoNothing()
      .returning();
    if (created[0]) return created[0];
    const raced = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);
    if (!raced[0]) throw new Error("Failed to create user settings");
    return raced[0];
  }

  async patchSettings(userId: number, patch: Partial<typeof userSettings.$inferInsert>) {
    await this.getSettings(userId);
    const rows = await this.db
      .update(userSettings)
      .set(patch)
      .where(eq(userSettings.userId, userId))
      .returning();
    if (!rows[0]) throw new Error("User settings not found");
    return rows[0];
  }

  async resetConversation(userId: number) {
    return this.db.transaction(async (tx) => {
      await tx.delete(chatTurns).where(eq(chatTurns.userId, userId));
      const current = await tx
        .select({ learnerMemory: userSettings.learnerMemory })
        .from(userSettings)
        .where(eq(userSettings.userId, userId))
        .limit(1);
      const memory = clearOpenThreads(parseLearnerMemory(current[0]?.learnerMemory));
      const rows = await tx
        .update(userSettings)
        .set({
          topic: "everyday",
          sessionTopicText: null,
          pendingAction: null,
          awaitingTopicChangeOpener: true,
          learnerMemory: memory,
        })
        .where(eq(userSettings.userId, userId))
        .returning();
      return rows[0] ?? this.getSettings(userId);
    });
  }

  /** Re-enable first-time correction guidance after a Day 30 return. */
  async resetCorrectionGuidance(userId: number) {
    return this.patchSettings(userId, {
      correctGuidanceShown: false,
      repeatTipGuidanceShown: false,
    });
  }

  async getPatternOccurrence(
    userId: number,
    patternKey: string,
    kind: "mistake" | "fluency",
  ): Promise<{ occurrenceCount: number; firstExplanation: string | null } | null> {
    const rows = await this.db
      .select({
        occurrenceCount: learnerPatternOccurrences.occurrenceCount,
        firstExplanation: learnerPatternOccurrences.firstExplanation,
      })
      .from(learnerPatternOccurrences)
      .where(
        and(
          eq(learnerPatternOccurrences.userId, userId),
          eq(learnerPatternOccurrences.patternKey, patternKey),
          eq(learnerPatternOccurrences.kind, kind),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async recordPatternOccurrence(input: {
    userId: number;
    patternKey: string;
    kind: "mistake" | "fluency";
    explanation: string;
  }): Promise<{ occurrenceCount: number; firstExplanation: string | null }> {
    const existing = await this.getPatternOccurrence(input.userId, input.patternKey, input.kind);
    if (!existing) {
      const rows = await this.db
        .insert(learnerPatternOccurrences)
        .values({
          userId: input.userId,
          patternKey: input.patternKey,
          kind: input.kind,
          occurrenceCount: 1,
          firstExplanation: input.explanation || null,
          updatedAt: new Date(),
        })
        .returning({
          occurrenceCount: learnerPatternOccurrences.occurrenceCount,
          firstExplanation: learnerPatternOccurrences.firstExplanation,
        });
      if (!rows[0]) throw new Error("Failed to record pattern occurrence");
      return rows[0];
    }
    const rows = await this.db
      .update(learnerPatternOccurrences)
      .set({
        occurrenceCount: existing.occurrenceCount + 1,
        firstExplanation: existing.firstExplanation ?? (input.explanation || null),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(learnerPatternOccurrences.userId, input.userId),
          eq(learnerPatternOccurrences.patternKey, input.patternKey),
          eq(learnerPatternOccurrences.kind, input.kind),
        ),
      )
      .returning({
        occurrenceCount: learnerPatternOccurrences.occurrenceCount,
        firstExplanation: learnerPatternOccurrences.firstExplanation,
      });
    if (!rows[0]) throw new Error("Failed to update pattern occurrence");
    return rows[0];
  }

  async getHistory(
    userId: number,
  ): Promise<Array<{ role: "user" | "assistant"; content: string }>> {
    const recentTurns = await this.db
      .select({
        id: chatTurns.id,
        userContent: chatTurns.userContent,
        aiReplyText: chatTurns.aiReplyText,
      })
      .from(chatTurns)
      .where(eq(chatTurns.userId, userId))
      .orderBy(desc(chatTurns.id))
      .limit(this.historyLimit);
    return recentTurns
      .reverse()
      .flatMap((turn) => [
        ...(turn.userContent.trim() ? [{ role: "user" as const, content: turn.userContent }] : []),
        ...(turn.aiReplyText.trim()
          ? [{ role: "assistant" as const, content: turn.aiReplyText }]
          : []),
      ]);
  }

  async recordChatTurn(input: typeof chatTurns.$inferInsert): Promise<number> {
    const rows = await this.db.insert(chatTurns).values(input).returning({ id: chatTurns.id });
    if (!rows[0]) throw new Error("Failed to record chat turn");
    return rows[0].id;
  }

  async recordAssistantTurn(
    userId: number,
    content: string,
    sourcePlatform: "telegram" | "web" = "telegram",
  ): Promise<number> {
    return this.recordChatTurn({
      userId,
      inputSource: "text",
      userContent: "",
      aiReplyText: content,
      correction: null,
      hasAudio: false,
      sourcePlatform,
      createdAt: new Date(),
    });
  }

  async getLatestChatTurn(userId: number) {
    const rows = await this.db
      .select()
      .from(chatTurns)
      .where(eq(chatTurns.userId, userId))
      .orderBy(desc(chatTurns.id))
      .limit(1);
    return rows[0] ?? null;
  }

  async listPracticeTurnsForUser(userId: number, limit = 100): Promise<PracticeTurnDebug[]> {
    const rows = await this.db
      .select()
      .from(chatTurns)
      .where(eq(chatTurns.userId, userId))
      .orderBy(asc(chatTurns.createdAt), asc(chatTurns.id))
      .limit(limit);
    return rows.map((row) => ({
      learner_input: row.userContent,
      correction_summary: (row.correction as PracticeTurnDebug["correction_summary"]) ?? null,
      tutor_reply: row.aiReplyText,
      voice: row.inputSource === "voice",
      created_at: row.createdAt.toISOString(),
    }));
  }

  async listHowToSayQueriesForUser(userId: number, limit = 100): Promise<HowToSayQueryDebug[]> {
    const phrases = await this.db
      .select({
        query: learnerDailyPhrases.query,
        phraseText: learnerDailyPhrases.phraseText,
        translation: learnerDailyPhrases.translation,
        createdAt: learnerDailyPhrases.createdAt,
      })
      .from(learnerDailyPhrases)
      .where(
        and(eq(learnerDailyPhrases.userId, userId), eq(learnerDailyPhrases.source, "how_to_say")),
      )
      .orderBy(learnerDailyPhrases.createdAt, learnerDailyPhrases.id)
      .limit(limit);
    const fromPhrases: HowToSayQueryDebug[] = phrases
      .filter((row) => typeof row.query === "string" && row.query.length > 0)
      .map((row) => ({
        query: row.query as string,
        phrase_text: row.phraseText,
        translation: row.translation ?? "",
        created_at: row.createdAt.toISOString(),
      }));

    const failures = await this.pool.query<{
      details: Record<string, unknown> | null;
      created_at: Date;
    }>(
      `SELECT details, created_at
       FROM operation_attempts
       WHERE user_id = $1
         AND operation = 'how_to_say'
         AND status = 'fail'
         AND details ? 'query'
       ORDER BY created_at ASC, id ASC
       LIMIT $2`,
      [userId, limit],
    );
    const fromFailures: HowToSayQueryDebug[] = failures.rows.map((row) => {
      const details = row.details ?? {};
      const query = typeof details.query === "string" ? details.query : "";
      return {
        query,
        phrase_text: typeof details.phrase_text === "string" ? details.phrase_text : "",
        translation: typeof details.translation === "string" ? details.translation : "",
        created_at: row.created_at.toISOString(),
      };
    });

    return [...fromPhrases, ...fromFailures]
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .slice(0, limit);
  }

  async putVoiceTranscription(
    chatId: number,
    messageId: number,
    textValue: string,
    ttlSeconds: number,
  ): Promise<void> {
    await this.db
      .insert(voiceReplyTranscriptions)
      .values({
        chatId,
        messageId,
        text: textValue,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      })
      .onConflictDoUpdate({
        target: [voiceReplyTranscriptions.chatId, voiceReplyTranscriptions.messageId],
        set: { text: textValue, expiresAt: new Date(Date.now() + ttlSeconds * 1000) },
      });
  }

  async getVoiceTranscription(chatId: number, messageId: number): Promise<string | null> {
    const rows = await this.db
      .select({ text: voiceReplyTranscriptions.text })
      .from(voiceReplyTranscriptions)
      .where(
        and(
          eq(voiceReplyTranscriptions.chatId, chatId),
          eq(voiceReplyTranscriptions.messageId, messageId),
        ),
      )
      .limit(1);
    return rows[0]?.text ?? null;
  }

  listTelegramIds(): Promise<number[]> {
    return this.pool
      .query<{ provider_id: string }>(
        "SELECT provider_id FROM user_identities WHERE provider = 'telegram' ORDER BY user_id",
      )
      .then((result) => result.rows.map((row) => Number(row.provider_id)));
  }

  async pendingPhrase() {
    return (
      (
        await this.db
          .select()
          .from(phraseOfTheDay)
          .where(eq(phraseOfTheDay.telegramBroadcasted, false))
          .orderBy(phraseOfTheDay.dateSent)
          .limit(1)
      )[0] ?? null
    );
  }

  async learnerPhraseHistory(userId: number): Promise<string[]> {
    const rows = await this.db
      .select({ phraseText: learnerDailyPhrases.phraseText })
      .from(learnerDailyPhrases)
      .where(eq(learnerDailyPhrases.userId, userId))
      .orderBy(desc(learnerDailyPhrases.id));
    return rows.map((row) => row.phraseText);
  }

  async learnerPhraseFeedback(userId: number): Promise<{
    moreLikeThis: string[];
    notForMe: string[];
  }> {
    const rows = await this.db
      .select({
        phraseText: learnerDailyPhrases.phraseText,
        feedback: learnerDailyPhrases.feedback,
      })
      .from(learnerDailyPhrases)
      .where(eq(learnerDailyPhrases.userId, userId))
      .orderBy(desc(learnerDailyPhrases.id));
    return {
      moreLikeThis: rows
        .filter((row) => row.feedback === "more_like_this")
        .map((row) => row.phraseText),
      notForMe: rows.filter((row) => row.feedback === "not_for_me").map((row) => row.phraseText),
    };
  }

  async recordLearnerPhrase(input: {
    userId: number;
    phraseText: string;
    translation: string;
    examples: string[];
    localDate: string;
    source?: "daily" | "how_to_say";
    query?: string | null;
  }) {
    const source = input.source ?? "daily";
    const rows = await this.db
      .insert(learnerDailyPhrases)
      .values({
        userId: input.userId,
        phraseText: input.phraseText,
        translation: input.translation,
        examples: input.examples,
        feedback: null,
        telegramDelivered: false,
        localDate: input.localDate,
        source,
        query: input.query ?? null,
        createdAt: new Date(),
      })
      .onConflictDoNothing({
        target: [learnerDailyPhrases.userId, learnerDailyPhrases.phraseText],
      })
      .returning();
    if (rows[0]) {
      return {
        ...rows[0],
        examples: (rows[0].examples as string[] | null) ?? [],
      };
    }
    const existing = await this.db
      .select()
      .from(learnerDailyPhrases)
      .where(
        and(
          eq(learnerDailyPhrases.userId, input.userId),
          eq(learnerDailyPhrases.phraseText, input.phraseText),
        ),
      )
      .limit(1);
    if (!existing[0]) throw new Error("Failed to record learner phrase history");
    if (source === "daily") {
      throw new Error(`Daily Phrase already in learner history: ${input.phraseText}`);
    }
    return {
      ...existing[0],
      examples: (existing[0].examples as string[] | null) ?? [],
    };
  }

  async getLearnerPhraseForLocalDate(userId: number, localDate: string) {
    const rows = await this.db
      .select()
      .from(learnerDailyPhrases)
      .where(
        and(
          eq(learnerDailyPhrases.userId, userId),
          eq(learnerDailyPhrases.localDate, localDate),
          eq(learnerDailyPhrases.source, "daily"),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async listRecentlyActiveLearners(
    now = new Date(),
  ): Promise<Array<{ userId: number; telegramId: number; uiLang: string }>> {
    const result = await this.pool.query<{
      user_id: string;
      telegram_id: string;
      ui_lang: string;
    }>(
      `SELECT DISTINCT ON (u.id)
         u.id::text AS user_id,
         ui.provider_id AS telegram_id,
         COALESCE(us.ui_lang, 'en') AS ui_lang
       FROM users u
       INNER JOIN user_identities ui
         ON ui.user_id = u.id AND ui.provider = 'telegram'
       INNER JOIN usage_events ue
         ON ue.user_id = u.id
        AND ue.event_type IN ('message', 'voice_message')
        AND ue.occurred_at >= $1
       LEFT JOIN user_settings us ON us.user_id = u.id
       ORDER BY u.id, ue.occurred_at DESC`,
      [new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000)],
    );
    return result.rows.map((row) => ({
      userId: Number(row.user_id),
      telegramId: Number(row.telegram_id),
      uiLang: row.ui_lang,
    }));
  }

  async listPendingLearnerPhrases(): Promise<
    Array<{
      id: number;
      userId: number;
      telegramId: number;
      phraseText: string;
      translation: string | null;
      examples: string[] | null;
      uiLang: string;
    }>
  > {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      telegram_id: string;
      phrase_text: string;
      translation: string | null;
      examples: string[] | null;
      ui_lang: string;
    }>(
      `SELECT ldp.id::text AS id,
              ldp.user_id::text AS user_id,
              ui.provider_id AS telegram_id,
              ldp.phrase_text,
              ldp.translation,
              ldp.examples,
              COALESCE(us.ui_lang, 'en') AS ui_lang
       FROM learner_daily_phrases ldp
       INNER JOIN user_identities ui
         ON ui.user_id = ldp.user_id AND ui.provider = 'telegram'
       LEFT JOIN user_settings us ON us.user_id = ldp.user_id
       WHERE ldp.telegram_delivered = FALSE
         AND ldp.source = 'daily'
       ORDER BY ldp.id`,
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      userId: Number(row.user_id),
      telegramId: Number(row.telegram_id),
      phraseText: row.phrase_text,
      translation: row.translation,
      examples: row.examples,
      uiLang: row.ui_lang,
    }));
  }

  async markLearnerPhraseDelivered(id: number): Promise<void> {
    await this.db
      .update(learnerDailyPhrases)
      .set({ telegramDelivered: true })
      .where(eq(learnerDailyPhrases.id, id));
  }

  async setLearnerPhraseFeedback(
    userId: number,
    phraseId: number,
    feedback: "more_like_this" | "not_for_me",
  ): Promise<boolean> {
    const rows = await this.db
      .update(learnerDailyPhrases)
      .set({ feedback })
      .where(and(eq(learnerDailyPhrases.id, phraseId), eq(learnerDailyPhrases.userId, userId)))
      .returning({ id: learnerDailyPhrases.id });
    return rows.length > 0;
  }

  async getLifecycleState(userId: number): Promise<{
    day3CooldownUntil: Date | null;
    day7CooldownUntil: Date | null;
    promptsSentThisEpisode: LifecyclePromptsSent;
    lastPracticeAt: Date | null;
  }> {
    const rows = await this.db
      .select()
      .from(learnerLifecycleState)
      .where(eq(learnerLifecycleState.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return {
        day3CooldownUntil: null,
        day7CooldownUntil: null,
        promptsSentThisEpisode: emptyPromptsSent(),
        lastPracticeAt: null,
      };
    }
    return {
      day3CooldownUntil: row.day3CooldownUntil,
      day7CooldownUntil: row.day7CooldownUntil,
      promptsSentThisEpisode: {
        day1: row.day1Sent,
        day2: row.day2Sent,
        day3: row.day3Sent,
        day7: row.day7Sent,
        day30: row.day30Sent,
      },
      lastPracticeAt: row.lastPracticeAt,
    };
  }

  async ensureLifecycleState(userId: number): Promise<void> {
    await this.db
      .insert(learnerLifecycleState)
      .values({
        userId,
        updatedAt: new Date(),
      })
      .onConflictDoNothing();
  }

  async markLifecyclePromptSent(userId: number, promptType: LifecyclePromptType): Promise<void> {
    await this.ensureLifecycleState(userId);
    const column = {
      day1: { day1Sent: true },
      day2: { day2Sent: true },
      day3: { day3Sent: true },
      day7: { day7Sent: true },
      day30: { day30Sent: true },
    }[promptType];
    await this.db
      .update(learnerLifecycleState)
      .set({ ...column, updatedAt: new Date() })
      .where(eq(learnerLifecycleState.userId, userId));
  }

  async onPracticeTurnCompleted(userId: number, practicedAt = new Date()): Promise<void> {
    await this.ensureLifecycleState(userId);
    const state = await this.getLifecycleState(userId);
    const next = endInactivityEpisodeOnPracticeTurn({
      practicedAt,
      promptsSentThisEpisode: state.promptsSentThisEpisode,
      day3CooldownUntil: state.day3CooldownUntil,
      day7CooldownUntil: state.day7CooldownUntil,
    });
    if (next.resetCorrectionGuidance) {
      await this.resetCorrectionGuidance(userId);
    }
    await this.db
      .update(learnerLifecycleState)
      .set({
        lastPracticeAt: next.lastPracticeAt,
        updatedAt: practicedAt,
        day1Sent: next.promptsSentThisEpisode.day1,
        day2Sent: next.promptsSentThisEpisode.day2,
        day3Sent: next.promptsSentThisEpisode.day3,
        day7Sent: next.promptsSentThisEpisode.day7,
        day30Sent: next.promptsSentThisEpisode.day30,
        day3CooldownUntil: next.day3CooldownUntil,
        day7CooldownUntil: next.day7CooldownUntil,
      })
      .where(eq(learnerLifecycleState.userId, userId));
  }

  async getLifecyclePackageForLocalDate(userId: number, localDate: string) {
    const rows = await this.db
      .select()
      .from(lifecycleOutreachPackages)
      .where(
        and(
          eq(lifecycleOutreachPackages.userId, userId),
          eq(lifecycleOutreachPackages.localDate, localDate),
        ),
      )
      .limit(1);
    return rows[0]
      ? {
          ...rows[0],
          bubbles: rows[0].bubbles as LifecycleBubble[],
        }
      : null;
  }

  async recordLifecyclePackage(input: {
    userId: number;
    localDate: string;
    promptType: LifecyclePromptType;
    packageType: "paired" | "phrase_only";
    bubbles: LifecycleBubble[];
    ignoreStaleChatTopics: boolean;
  }) {
    const rows = await this.db
      .insert(lifecycleOutreachPackages)
      .values({
        userId: input.userId,
        localDate: input.localDate,
        promptType: input.promptType,
        packageType: input.packageType,
        bubbles: input.bubbles,
        ignoreStaleChatTopics: input.ignoreStaleChatTopics,
        telegramDelivered: false,
        createdAt: new Date(),
      })
      .returning();
    if (!rows[0]) throw new Error("Failed to record lifecycle package");
    return {
      ...rows[0],
      bubbles: rows[0].bubbles as LifecycleBubble[],
    };
  }

  async listPendingLifecyclePackages(): Promise<
    Array<{
      id: number;
      userId: number;
      telegramId: number;
      uiLang: string;
      bubbles: LifecycleBubble[];
    }>
  > {
    const result = await this.pool.query<{
      id: string;
      user_id: string;
      telegram_id: string;
      ui_lang: string;
      bubbles: LifecycleBubble[];
    }>(
      `SELECT p.id::text AS id,
              p.user_id::text AS user_id,
              ui.provider_id AS telegram_id,
              COALESCE(us.ui_lang, 'en') AS ui_lang,
              p.bubbles
       FROM lifecycle_outreach_packages p
       INNER JOIN user_identities ui
         ON ui.user_id = p.user_id AND ui.provider = 'telegram'
       LEFT JOIN user_settings us ON us.user_id = p.user_id
       WHERE p.telegram_delivered = FALSE
       ORDER BY p.id`,
    );
    return result.rows.map((row) => ({
      id: Number(row.id),
      userId: Number(row.user_id),
      telegramId: Number(row.telegram_id),
      uiLang: row.ui_lang,
      bubbles: row.bubbles,
    }));
  }

  async markLifecyclePackageDelivered(id: number): Promise<void> {
    await this.db
      .update(lifecycleOutreachPackages)
      .set({ telegramDelivered: true })
      .where(eq(lifecycleOutreachPackages.id, id));
  }

  async listLearnersForLifecycleEvaluation(): Promise<
    Array<{ userId: number; telegramId: number; uiLang: string }>
  > {
    const result = await this.pool.query<{
      user_id: string;
      telegram_id: string;
      ui_lang: string;
    }>(
      `SELECT DISTINCT ON (u.id)
         u.id::text AS user_id,
         ui.provider_id AS telegram_id,
         COALESCE(us.ui_lang, 'en') AS ui_lang
       FROM users u
       INNER JOIN user_identities ui
         ON ui.user_id = u.id AND ui.provider = 'telegram'
       LEFT JOIN user_settings us ON us.user_id = u.id
       WHERE EXISTS (
         SELECT 1 FROM learner_lifecycle_state ls
         WHERE ls.user_id = u.id AND ls.last_practice_at IS NOT NULL
       )
       OR EXISTS (
         SELECT 1 FROM practice_turns pt
         WHERE pt.user_id = u.id AND pt.status = 'completed' AND pt.completed_at IS NOT NULL
       )
       ORDER BY u.id`,
    );
    return result.rows.map((row) => ({
      userId: Number(row.user_id),
      telegramId: Number(row.telegram_id),
      uiLang: row.ui_lang,
    }));
  }

  async lastCompletedPracticeAt(userId: number): Promise<Date | null> {
    const practice = await this.pool.query<{ completed_at: Date | null }>(
      `SELECT completed_at
       FROM practice_turns
       WHERE user_id = $1 AND status = 'completed' AND completed_at IS NOT NULL
       ORDER BY completed_at DESC
       LIMIT 1`,
      [userId],
    );
    return practice.rows[0]?.completed_at ?? null;
  }

  async thirtyDayPracticeRetention(now = new Date()): Promise<{
    eligible: number;
    retained: number;
    rate: number | null;
  }> {
    const windowEnd = now;
    const windowStart = new Date(now.getTime() - 30 * 86_400_000);
    const cohortStart = new Date(now.getTime() - 60 * 86_400_000);
    const cohortEnd = new Date(now.getTime() - 30 * 86_400_000);
    const result = await this.pool.query<{ eligible: string; retained: string }>(
      `WITH cohort AS (
         SELECT DISTINCT user_id
         FROM practice_turns
         WHERE status = 'completed'
           AND completed_at >= $1
           AND completed_at < $2
       ),
       retained AS (
         SELECT DISTINCT c.user_id
         FROM cohort c
         INNER JOIN practice_turns pt
           ON pt.user_id = c.user_id
          AND pt.status = 'completed'
          AND pt.completed_at >= $3
          AND pt.completed_at <= $4
       )
       SELECT
         (SELECT COUNT(*)::text FROM cohort) AS eligible,
         (SELECT COUNT(*)::text FROM retained) AS retained`,
      [cohortStart, cohortEnd, windowStart, windowEnd],
    );
    const eligible = Number(result.rows[0]?.eligible ?? 0);
    const retained = Number(result.rows[0]?.retained ?? 0);
    return {
      eligible,
      retained,
      rate: eligible === 0 ? null : retained / eligible,
    };
  }

  query<Row extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
    return this.pool.query<Row>(sql, values);
  }

  async getOverviewProductPulse(days = 7): Promise<{
    recentlyActiveLearners: number;
    practiceTurns: number;
    activeSubscriptions: number;
    newSubscriptions: number;
  }> {
    const since = new Date(Date.now() - days * 86_400_000);
    const result = await this.pool.query<{
      recently_active_learners: number;
      practice_turns: number;
      active_subscriptions: number;
      new_subscriptions: number;
    }>(
      `SELECT
         (SELECT COUNT(DISTINCT user_id)::int
            FROM chat_turns
           WHERE created_at >= $1) AS recently_active_learners,
         (SELECT COUNT(*)::int
            FROM chat_turns
           WHERE created_at >= $1) AS practice_turns,
         (SELECT COUNT(*)::int
            FROM subscriptions
           WHERE status = 'active'
             AND expires_at > NOW()) AS active_subscriptions,
         (SELECT COUNT(*)::int
            FROM subscriptions
           WHERE created_at >= $1) AS new_subscriptions`,
      [since],
    );
    const row = result.rows[0];
    return {
      recentlyActiveLearners: Number(row?.recently_active_learners ?? 0),
      practiceTurns: Number(row?.practice_turns ?? 0),
      activeSubscriptions: Number(row?.active_subscriptions ?? 0),
      newSubscriptions: Number(row?.new_subscriptions ?? 0),
    };
  }

  async countOpenOperationFailures(hours = 24): Promise<number> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const result = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM operation_attempts
       WHERE status = 'fail' AND created_at >= $1`,
      [since],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async recordOperationAttempt(input: OperationAttemptInput): Promise<void> {
    await this.db.insert(operationAttempts).values({
      userId: input.userId ?? null,
      operation: input.operation,
      status: input.status,
      errorMessage: input.errorMessage ?? null,
      details: input.details ?? {},
      createdAt: new Date(),
    });
  }

  async finalizeOperationAttempt(input: FinalizeOperationAttemptInput): Promise<void> {
    const patchDetails = input.details ?? {};
    if (input.sessionId) {
      const updated = await this.pool.query<{ id: number }>(
        `UPDATE operation_attempts
         SET status = $1,
             error_message = $2,
             details = COALESCE(details, '{}'::jsonb) || $3::jsonb
         WHERE id = (
           SELECT id FROM operation_attempts
           WHERE operation = $4
             AND status = 'started'
             AND details->>'session_id' = $5
           ORDER BY created_at DESC
           LIMIT 1
         )
         RETURNING id`,
        [
          input.status,
          input.errorMessage ?? null,
          JSON.stringify(patchDetails),
          input.operation,
          input.sessionId,
        ],
      );
      if (updated.rows[0]) return;
    }
    await this.recordOperationAttempt({
      userId: input.userId ?? null,
      operation: input.operation,
      status: input.status,
      errorMessage: input.errorMessage ?? null,
      details: {
        ...patchDetails,
        ...(input.sessionId ? { session_id: input.sessionId } : {}),
      },
    });
  }

  async getReliabilitySummary(hours = 24): Promise<ReliabilityOperationSummary[]> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const result = await this.pool.query<{
      operation: string;
      attempts: number;
      successes: number;
      failures: number;
    }>(
      `SELECT operation,
              COUNT(*)::int AS attempts,
              COUNT(*) FILTER (WHERE status = 'success')::int AS successes,
              COUNT(*) FILTER (WHERE status = 'fail')::int AS failures
       FROM operation_attempts
       WHERE created_at >= $1
       GROUP BY operation`,
      [since],
    );
    return mergeReliabilityCounts(result.rows);
  }

  async listReliabilityFailures(
    operation: string,
    hours = 24,
    page = 1,
    limit = 50,
  ): Promise<{ failures: ReliabilityFailure[]; total: number }> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const offset = (page - 1) * limit;
    const [rows, count] = await Promise.all([
      this.pool.query<{
        id: number;
        user_id: number | null;
        operation: string;
        error_message: string | null;
        details: Record<string, unknown> | null;
        created_at: Date;
      }>(
        `SELECT id, user_id, operation, error_message, details, created_at
         FROM operation_attempts
         WHERE operation = $1 AND status = 'fail' AND created_at >= $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4`,
        [operation, since, limit, offset],
      ),
      this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM operation_attempts
         WHERE operation = $1 AND status = 'fail' AND created_at >= $2`,
        [operation, since],
      ),
    ]);
    return {
      failures: rows.rows.map((row) => ({
        id: row.id,
        user_id: row.user_id,
        operation: row.operation,
        error_message: row.error_message,
        details: row.details ?? {},
        created_at: row.created_at.toISOString(),
      })),
      total: Number(count.rows[0]?.count ?? 0),
    };
  }
}
