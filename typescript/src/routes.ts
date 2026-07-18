import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { serviceAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { PaywallError } from "./subscription-service.js";
import { validateCustomTopic } from "./topics.js";

const idParams = z.object({ user_id: z.coerce.number().int().positive() });
const telegramIdentity = z.object({
  telegram_id: z.number().int(),
  username: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
});
const settingsPatch = z.object({
  level: z.enum(["beginner", "intermediate", "advanced", "native"]).optional(),
  topic: z
    .enum([
      "everyday",
      "shopping",
      "housing",
      "work",
      "official",
      "health",
      "food",
      "social",
      "studies",
      "hobbies",
    ])
    .optional(),
  corrections: z.enum(["comprehensive", "critical"]).nullable().optional(),
  corrections_explicit: z.boolean().optional(),
  reply_mode: z.enum(["voice", "text"]).optional(),
  voice_speed: z.enum(["slow", "normal", "fast"]).optional(),
  ui_lang: z.string().min(2).max(10).optional(),
  explanation_lang: z.string().min(2).max(10).optional(),
  explanations_in_your_language: z.boolean().optional(),
  pronouns: z.enum(["he", "she", "they"]).nullable().optional(),
  session_topic_text: z.string().max(200).nullable().optional(),
  pending_action: z.string().nullable().optional(),
  awaiting_topic_change_opener: z.boolean().optional(),
  custom_topic: z.string().max(200).nullable().optional(),
  begin_custom_topic: z.boolean().optional(),
  clear_awaiting_topic_change_opener: z.boolean().optional(),
});

function externalSettings(value: Awaited<ReturnType<FastifyInstance["store"]["getSettings"]>>) {
  return {
    user_id: value.userId,
    level: value.level,
    topic: value.topic,
    corrections: value.corrections,
    corrections_explicit: value.correctionsExplicit,
    reply_mode: value.replyMode,
    voice_speed: value.voiceSpeed,
    ui_lang: value.uiLang,
    explanation_lang: value.explanationLang,
    explanations_in_your_language: value.explanationsInYourLanguage,
    pronouns: value.pronouns,
    session_topic_text: value.sessionTopicText,
    pending_action: value.pendingAction,
    awaiting_topic_change_opener: value.awaitingTopicChangeOpener,
  };
}

function correctionHasFeedback(correction: unknown): boolean {
  if (!correction || typeof correction !== "object") return false;
  const value = correction as { mistakes?: unknown[]; fluency_tip?: unknown };
  return (Array.isArray(value.mistakes) && value.mistakes.length > 0) || Boolean(value.fluency_tip);
}

function normalizeComparable(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

async function recordPracticeFeedbackAnalytics(
  app: FastifyInstance,
  userId: number,
  learnerText: string,
  previous: Awaited<ReturnType<FastifyInstance["store"]["getLatestChatTurn"]>>,
  correction: {
    mistakes?: unknown[];
    fluency_tip?: unknown;
    corrected?: string;
  } | null,
): Promise<void> {
  if (previous && correctionHasFeedback(previous.correction)) {
    await app.services.analytics.record(
      "conversation.continued_after_feedback",
      "chatty-rest",
      userId,
      {},
    );
    const previousCorrection =
      previous.correction && typeof previous.correction === "object"
        ? (previous.correction as { corrected?: string; fluency_tip?: { suggestion?: string } })
        : null;
    const targets = [
      previousCorrection?.corrected,
      previousCorrection?.fluency_tip?.suggestion,
    ].filter((value): value is string => Boolean(value));
    const learner = normalizeComparable(learnerText);
    if (
      targets.some(
        (target) =>
          learner === normalizeComparable(target) ||
          learner.includes(normalizeComparable(target)) ||
          normalizeComparable(target).includes(learner),
      )
    ) {
      await app.services.analytics.record("feedback.repeat_detected", "chatty-rest", userId, {});
    }
  }
  if (!correction) return;
  const hasMistakes = Array.isArray(correction.mistakes) && correction.mistakes.length > 0;
  const hasFluencyTip = Boolean(correction.fluency_tip);
  if (hasMistakes) {
    await app.services.analytics.record("correction.shown", "chatty-rest", userId, {
      mistake_count: correction.mistakes?.length ?? 0,
    });
  }
  if (hasFluencyTip) {
    await app.services.analytics.record("fluency_tip.shown", "chatty-rest", userId, {});
  }
  if (hasMistakes || hasFluencyTip) {
    await app.services.analytics.record("repeat_nudge.shown", "chatty-rest", userId, {
      has_mistakes: hasMistakes,
      has_fluency_tip: hasFluencyTip,
    });
  }
}

export function registerCoreRoutes(app: FastifyInstance, config: RestConfig): void {
  const serviceAuth = serviceAuthenticator(config);

  app.post("/v1/auth/telegram-service", { preHandler: serviceAuth }, async (request) => {
    const body = telegramIdentity.parse(request.body);
    const userId = await app.store.getOrCreateIdentity("telegram", String(body.telegram_id), {
      ...(body.username ? { username: body.username } : {}),
      ...(body.first_name ? { firstName: body.first_name } : {}),
    });
    return { user_id: userId };
  });

  app.get("/v1/users/:user_id/settings", { preHandler: serviceAuth }, async (request) => {
    const { user_id } = idParams.parse(request.params);
    return externalSettings(await app.store.getSettings(user_id));
  });

  app.patch("/v1/users/:user_id/settings", { preHandler: serviceAuth }, async (request, reply) => {
    const { user_id } = idParams.parse(request.params);
    const body = settingsPatch.parse(request.body);
    if (body.begin_custom_topic) {
      return externalSettings(
        await app.store.patchSettings(user_id, {
          pendingAction: "awaiting_custom_topic",
        }),
      );
    }
    if (body.custom_topic !== undefined && body.custom_topic !== null) {
      const validated = validateCustomTopic(body.custom_topic);
      if (!validated.ok) {
        await app.services.analytics.record("custom_topic.rejected", "chatty-rest", user_id, {
          reason: validated.reason,
        });
        return reply.status(400).send({
          detail:
            validated.reason === "unsafe"
              ? "custom_topic_rejected"
              : "custom_topic_empty",
          reason: validated.reason,
        });
      }
      await app.services.analytics.record("custom_topic.submitted", "chatty-rest", user_id, {
        topic: validated.topic,
      });
      return externalSettings(
        await app.store.patchSettings(user_id, {
          sessionTopicText: validated.topic,
          pendingAction: null,
          awaitingTopicChangeOpener: false,
        }),
      );
    }
    if (body.topic !== undefined) {
      await app.services.analytics.record("topic.selected", "chatty-rest", user_id, {
        topic: body.topic,
        kind: "predefined",
      });
    }
    let sessionTopicPatch: { sessionTopicText: string | null; pendingAction?: null } | undefined;
    if (body.session_topic_text !== undefined) {
      if (body.session_topic_text === null) {
        sessionTopicPatch = { sessionTopicText: null };
      } else {
        const validated = validateCustomTopic(body.session_topic_text);
        if (!validated.ok) {
          await app.services.analytics.record("custom_topic.rejected", "chatty-rest", user_id, {
            reason: validated.reason,
          });
          return reply.status(400).send({
            detail:
              validated.reason === "unsafe" ? "custom_topic_rejected" : "custom_topic_empty",
            reason: validated.reason,
          });
        }
        sessionTopicPatch = { sessionTopicText: validated.topic, pendingAction: null };
      }
    }
    return externalSettings(
      await app.store.patchSettings(user_id, {
        ...(body.level === undefined ? {} : { level: body.level }),
        ...(body.topic === undefined
          ? {}
          : { topic: body.topic, sessionTopicText: null, pendingAction: null }),
        ...(body.corrections === undefined ? {} : { corrections: body.corrections }),
        ...(body.corrections_explicit === undefined
          ? {}
          : { correctionsExplicit: body.corrections_explicit }),
        ...(body.reply_mode === undefined ? {} : { replyMode: body.reply_mode }),
        ...(body.voice_speed === undefined ? {} : { voiceSpeed: body.voice_speed }),
        ...(body.ui_lang === undefined ? {} : { uiLang: body.ui_lang }),
        ...(body.explanation_lang === undefined ? {} : { explanationLang: body.explanation_lang }),
        ...(body.explanations_in_your_language === undefined
          ? {}
          : { explanationsInYourLanguage: body.explanations_in_your_language }),
        ...(body.pronouns === undefined ? {} : { pronouns: body.pronouns }),
        ...(sessionTopicPatch ?? {}),
        ...(body.pending_action === undefined ? {} : { pendingAction: body.pending_action }),
        ...(body.awaiting_topic_change_opener === undefined
          ? {}
          : { awaitingTopicChangeOpener: body.awaiting_topic_change_opener }),
        ...(body.clear_awaiting_topic_change_opener
          ? { awaitingTopicChangeOpener: false }
          : {}),
      }),
    );
  });

  app.post(
    "/v1/users/:user_id/settings/reset-conversation",
    { preHandler: serviceAuth },
    async (request) => {
      const { user_id } = idParams.parse(request.params);
      return externalSettings(await app.store.resetConversation(user_id));
    },
  );

  app.get("/v1/users/:user_id/access", { preHandler: serviceAuth }, async (request) => {
    const { user_id } = idParams.parse(request.params);
    return app.services.accessControl.check(user_id);
  });

  app.get("/v1/users/telegram-ids", { preHandler: serviceAuth }, () => app.store.listTelegramIds());

  app.put(
    "/v1/voice-replies/:chat_id/:message_id/transcription",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const params = z
        .object({ chat_id: z.coerce.number().int(), message_id: z.coerce.number().int() })
        .parse(request.params);
      const body = z
        .object({ text: z.string(), ttl_seconds: z.number().int().positive().max(604800) })
        .parse(request.body);
      await app.store.putVoiceTranscription(
        params.chat_id,
        params.message_id,
        body.text,
        body.ttl_seconds,
      );
      return reply.status(204).send();
    },
  );

  app.get(
    "/v1/voice-replies/:chat_id/:message_id/transcription",
    { preHandler: serviceAuth },
    async (request) => {
      const params = z
        .object({ chat_id: z.coerce.number().int(), message_id: z.coerce.number().int() })
        .parse(request.params);
      return { text: await app.store.getVoiceTranscription(params.chat_id, params.message_id) };
    },
  );

  app.get("/v1/features/:feature_key/evaluate", { preHandler: serviceAuth }, async (request) => {
    const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
    const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.query);
    return { feature_key, ...(await app.services.rollouts.evaluate(user_id, feature_key)) };
  });

  app.post("/v1/features/:feature_key/exposures", { preHandler: serviceAuth }, async (request) => {
    const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
    const body = z
      .object({
        user_id: z.number().int(),
        surface: z.string().default("bot"),
        metadata: z.record(z.string(), z.unknown()).default({}),
      })
      .parse(request.body);
    const decision = await app.services.rollouts.evaluate(body.user_id, feature_key);
    await app.store.query(
      "INSERT INTO feature_exposures (feature_key,user_id,enabled,metadata,exposed_at) VALUES ($1,$2,$3,$4::jsonb,NOW())",
      [
        feature_key,
        body.user_id,
        decision.enabled,
        JSON.stringify({ ...body.metadata, surface: body.surface }),
      ],
    );
    return { decision: { feature_key, ...decision } };
  });

  app.post("/v1/analytics/events", { preHandler: serviceAuth }, async (request) => {
    const body = z
      .object({
        event_name: z.string(),
        source_service: z.string().default("unknown"),
        user_id: z.number().int().nullable().optional(),
        metadata: z.record(z.string(), z.unknown()).default({}),
      })
      .parse(request.body);
    return {
      id: await app.services.analytics.record(
        body.event_name,
        body.source_service,
        body.user_id ?? undefined,
        body.metadata,
      ),
    };
  });

  app.get(
    "/v1/admin/phrase-of-the-day/pending-broadcast",
    { preHandler: serviceAuth },
    async () => {
      const phrase = await app.store.pendingPhrase();
      if (!phrase) return null;
      return {
        id: phrase.id,
        phrase_text: phrase.phraseText,
        translation: phrase.translation,
        examples: phrase.examples,
        date_sent: phrase.dateSent,
        useful_count: phrase.usefulCount,
        not_useful_count: phrase.notUsefulCount,
        telegram_broadcasted: phrase.telegramBroadcasted,
      };
    },
  );
  app.post(
    "/v1/admin/phrase-of-the-day/:phrase_id/mark-broadcasted",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const { phrase_id } = z.object({ phrase_id: z.coerce.number().int() }).parse(request.params);
      await app.store.query("UPDATE phrase_of_the_day SET telegram_broadcasted=TRUE WHERE id=$1", [
        phrase_id,
      ]);
      return reply.status(204).send();
    },
  );
  app.post(
    "/v1/telegram/callback-query/phrase-feedback",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const body = z
        .object({ phrase_id: z.number().int(), action: z.enum(["useful", "not_useful"]) })
        .parse(request.body);
      const column = body.action === "useful" ? "useful_count" : "not_useful_count";
      await app.store.query(`UPDATE phrase_of_the_day SET ${column}=${column}+1 WHERE id=$1`, [
        body.phrase_id,
      ]);
      return reply.status(204).send();
    },
  );

  app.post("/v1/messages", { preHandler: serviceAuth }, async (request, reply) => {
    const { user_id } = z
      .object({ user_id: z.coerce.number().int().positive() })
      .parse(request.query);
    const body = z
      .object({
        text: z.string().min(1).max(4000),
        correction_mode: z.enum(["comprehensive", "critical"]),
        input_source: z.enum(["text", "voice"]).default("text"),
      })
      .parse(request.body);
    try {
      await app.services.subscriptions.assertCanPractice(user_id);
    } catch (error) {
      if (error instanceof PaywallError) {
        return reply.status(403).send({ ...error.payload, request_id: request.id });
      }
      throw error;
    }
    const previous = await app.store.getLatestChatTurn(user_id);
    const result = await app.messageService.practice(
      user_id,
      body.text,
      body.correction_mode,
      body.input_source,
    );
    await app.services.subscriptions.recordBillableUsage(
      user_id,
      body.input_source === "voice" ? "voice_message" : "message",
    );
    await recordPracticeFeedbackAnalytics(app, user_id, body.text, previous, result.correction);
    return result;
  });

  app.post("/v1/messages/opener", { preHandler: serviceAuth }, async (request) => {
    const { user_id } = z
      .object({ user_id: z.coerce.number().int().positive() })
      .parse(request.query);
    const settings = await app.store.getSettings(user_id);
    const result = await app.messageService.opener(user_id);
    await app.services.analytics.record("opener.generated", "chatty-rest", user_id, {
      topic: settings.sessionTopicText ? "custom" : settings.topic,
      custom: Boolean(settings.sessionTopicText),
    });
    return result;
  });

  app.post("/v1/stt-reports", { preHandler: serviceAuth }, async (request) => {
    const body = z
      .object({
        user_id: z.number().int().positive(),
        chat_id: z.number().int(),
        message_id: z.number().int(),
        transcript_text: z.string(),
        voice_file_id: z.string(),
      })
      .parse(request.body);
    const existing = await app.store.query(
      "SELECT * FROM stt_reports WHERE chat_id=$1 AND message_id=$2 LIMIT 1",
      [body.chat_id, body.message_id],
    );
    if (existing.rows[0]) return existing.rows[0];
    const created = await app.store.query(
      `INSERT INTO stt_reports
       (user_id,chat_id,message_id,transcript_text,voice_file_id,created_at)
       VALUES ($1,$2,$3,$4,$5,NOW()) RETURNING *`,
      [body.user_id, body.chat_id, body.message_id, body.transcript_text, body.voice_file_id],
    );
    return created.rows[0] ?? { status: "created" };
  });

  app.post("/v1/voice/transcribe", { preHandler: serviceAuth }, async (request) => {
    const { user_id, chat_id, message_id, voice_file_id } = z
      .object({
        user_id: z.coerce.number().int().positive(),
        chat_id: z.coerce.number().int().optional(),
        message_id: z.coerce.number().int().optional(),
        voice_file_id: z.string().optional(),
      })
      .parse(request.query);
    const file = await request.file();
    if (!file) throw Object.assign(new Error("Voice file is required"), { statusCode: 422 });
    const bytes = new Uint8Array(await file.toBuffer());
    if (bytes.byteLength > 20_000_000) {
      throw Object.assign(new Error("Voice file is too large"), { statusCode: 413 });
    }
    const history = await app.store.getHistory(user_id);
    const previousAssistantMessage = [...history]
      .reverse()
      .find((item) => item.role === "assistant")?.content;
    const result = await app.stt.transcribe(
      bytes,
      file.mimetype,
      AbortSignal.timeout(config.speech.sttTimeoutMs),
      previousAssistantMessage ? { previousAssistantMessage } : undefined,
    );
    await app.store.query(
      `INSERT INTO stt_logs (user_id, model, audio_size, latency_ms, request_id, created_at)
       VALUES ($1,$2,$3,$4,$5,NOW())`,
      [user_id, result.model, bytes.byteLength, result.latencyMs, request.id],
    );
    if (chat_id !== undefined && message_id !== undefined && voice_file_id) {
      await app.store.query(
        `INSERT INTO voice_transcript_meta
         (chat_id,message_id,user_id,transcript_text,voice_file_id,created_at)
         VALUES ($1,$2,$3,$4,$5,NOW())
         ON CONFLICT (chat_id,message_id) DO UPDATE SET transcript_text=EXCLUDED.transcript_text,
         voice_file_id=EXCLUDED.voice_file_id`,
        [chat_id, message_id, user_id, result.text, voice_file_id],
      );
    }
    const chain =
      result.rawResponse && typeof result.rawResponse === "object"
        ? (result.rawResponse as Record<string, unknown>)
        : undefined;
    if (chain?.fallback_triggered === true) {
      await app.store.query(
        `INSERT INTO integration_errors
         (user_id,step,provider,error_type,error_message,details,created_at)
         VALUES ($1,'stt','chain','FallbackUsed','ElevenLabs result required STT fallback',$2,NOW())`,
        [user_id, JSON.stringify(chain)],
      );
    }
    return {
      text: result.text,
      latency_ms: result.latencyMs,
      provider: result.provider,
      model: result.model,
    };
  });

  app.post(
    "/v1/webhooks/stripe",
    {
      preParsing: async (request, _reply, payload) => {
        const chunks: Buffer[] = [];
        for await (const chunk of payload) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
        }
        const raw = Buffer.concat(chunks);
        (request as FastifyRequest & { rawBody?: Buffer }).rawBody = raw;
        const { Readable } = await import("node:stream");
        return Readable.from(raw);
      },
    },
    async (request, reply) => {
      const signature = request.headers["stripe-signature"];
      if (typeof signature !== "string") {
        return reply.status(400).send({ detail: "Missing Stripe signature" });
      }
      const payload =
        (request as FastifyRequest & { rawBody?: Buffer }).rawBody?.toString("utf8") ?? "";
      try {
        await app.services.subscriptions.handleStripeWebhook(payload, signature);
        return reply.status(204).send();
      } catch (error) {
        const statusCode =
          typeof error === "object" && error !== null && "statusCode" in error
            ? Number(error.statusCode)
            : 500;
        const message = error instanceof Error ? error.message : "Stripe webhook failed";
        return reply.status(statusCode >= 400 ? statusCode : 500).send({ detail: message });
      }
    },
  );
}
