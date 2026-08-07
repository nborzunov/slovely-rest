import { and, asc, desc, eq } from "drizzle-orm";
import { BaseStore } from "./base-store.js";
import { chatTurns, voiceReplyTranscriptions } from "../../domain/schema.js";

export type PracticeTurnDebug = {
  learner_input: string;
  correction_summary: Record<string, unknown> | null;
  tutor_reply: string;
  voice: boolean;
  created_at: string;
};

export class ChatStore extends BaseStore {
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
}
