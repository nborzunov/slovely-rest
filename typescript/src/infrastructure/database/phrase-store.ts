import { and, desc, eq } from "drizzle-orm";
import { BaseStore } from "./base-store.js";
import { learnerDailyPhrases, phraseOfTheDay } from "../../domain/schema.js";

export type HowToSayQueryDebug = {
  query: string;
  phrase_text: string;
  translation: string;
  created_at: string;
};

export class PhraseStore extends BaseStore {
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
         AND NOT EXISTS (
           SELECT 1 FROM lifecycle_outreach_packages lop
           WHERE lop.user_id = ldp.user_id
             AND lop.local_date = ldp.local_date
         )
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
}
