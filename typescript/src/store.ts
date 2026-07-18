import { and, desc, eq, lt } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

import {
  chatTurns,
  conversationHistory,
  phraseOfTheDay,
  userIdentities,
  users,
  userSettings,
  voiceReplyTranscriptions,
} from "./schema.js";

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
      await tx.delete(conversationHistory).where(eq(conversationHistory.userId, userId));
      const rows = await tx
        .update(userSettings)
        .set({
          topic: "everyday",
          sessionTopicText: null,
          pendingAction: null,
          awaitingTopicChangeOpener: true,
        })
        .where(eq(userSettings.userId, userId))
        .returning();
      return rows[0] ?? this.getSettings(userId);
    });
  }

  async appendHistory(userId: number, role: "user" | "assistant", content: string): Promise<void> {
    await this.db
      .insert(conversationHistory)
      .values({ userId, role, content, createdAt: new Date() });
    const keep = await this.db
      .select({ id: conversationHistory.id })
      .from(conversationHistory)
      .where(eq(conversationHistory.userId, userId))
      .orderBy(desc(conversationHistory.id))
      .limit(this.historyLimit);
    const boundary = keep.at(-1)?.id;
    if (boundary !== undefined) {
      await this.db
        .delete(conversationHistory)
        .where(and(eq(conversationHistory.userId, userId), lt(conversationHistory.id, boundary)));
    }
  }

  getHistory(userId: number) {
    return this.db
      .select()
      .from(conversationHistory)
      .where(eq(conversationHistory.userId, userId))
      .orderBy(conversationHistory.id);
  }

  async recordChatTurn(input: typeof chatTurns.$inferInsert): Promise<number> {
    const rows = await this.db.insert(chatTurns).values(input).returning({ id: chatTurns.id });
    if (!rows[0]) throw new Error("Failed to record chat turn");
    return rows[0].id;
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

  query<Row extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
    return this.pool.query<Row>(sql, values);
  }
}
