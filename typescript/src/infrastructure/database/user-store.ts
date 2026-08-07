import { and, eq } from "drizzle-orm";
import { BaseStore } from "./base-store.js";
import {
  clearOpenThreads,
  compactLearnerMemory,
  emptyLearnerMemory,
  type LearnerMemory,
} from "../../domain/learner-memory.js";
import {
  emptyPromptsSent,
  endInactivityEpisodeOnPracticeTurn,
  type LifecyclePromptType,
  type LifecyclePromptsSent,
} from "../../lifecycle-decision.js";
import type { LifecycleBubble } from "../../lifecycle-package.js";
import {
  chatTurns,
  learnerLifecycleState,
  learnerPatternOccurrences,
  lifecycleOutreachPackages,
  userIdentities,
  users,
  userSettings,
} from "../../domain/schema.js";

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

export class UserStore extends BaseStore {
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

  listTelegramIds(): Promise<number[]> {
    return this.pool
      .query<{ provider_id: string }>(
        "SELECT provider_id FROM user_identities WHERE provider = 'telegram' ORDER BY user_id",
      )
      .then((result) => result.rows.map((row) => Number(row.provider_id)));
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
    const column = ({
      day1: { day1Sent: true },
      day2: { day2Sent: true },
      day3: { day3Sent: true },
      day7: { day7Sent: true },
      day30: { day30Sent: true },
    } as Record<LifecyclePromptType, any>)[promptType];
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
}
