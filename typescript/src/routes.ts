import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";

import { serviceAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { allowPracticeOrSendPaywall } from "./paywall-http.js";
import { formatDailyPhraseCard } from "./phrase-service.js";
import { recordPracticeFeedbackAnalytics } from "./practice-feedback-analytics.js";
import { PRACTICE_TOPICS, validateCustomTopic } from "./topics.js";

const idParams = z.object({ user_id: z.coerce.number().int().positive() });
const telegramIdentity = z.object({
  telegram_id: z.number().int(),
  username: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
});
const settingsPatch = z.object({
  level: z.enum(["beginner", "intermediate", "advanced", "native"]).optional(),
  topic: z.enum(PRACTICE_TOPICS).optional(),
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

  app.get(
    "/v1/users/:user_id/practice-eligibility",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const { user_id } = idParams.parse(request.params);
      if (!(await allowPracticeOrSendPaywall(app, user_id, reply, request.id))) return;
      return { allowed: true };
    },
  );

  app.get(
    "/v1/users/:user_id/practice-admission",
    { preHandler: serviceAuth },
    async (request) => {
      const { user_id } = idParams.parse(request.params);
      return { active: await app.practiceAdmission.isActive(user_id) };
    },
  );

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
        await app.services.analytics.record("custom_topic.rejected", "slovely-rest", user_id, {
          reason: validated.reason,
        });
        return reply.status(400).send({
          detail: validated.reason === "unsafe" ? "custom_topic_rejected" : "custom_topic_empty",
          reason: validated.reason,
        });
      }
      await app.services.analytics.record("custom_topic.submitted", "slovely-rest", user_id, {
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
      await app.services.analytics.record("topic.selected", "slovely-rest", user_id, {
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
          await app.services.analytics.record("custom_topic.rejected", "slovely-rest", user_id, {
            reason: validated.reason,
          });
          return reply.status(400).send({
            detail: validated.reason === "unsafe" ? "custom_topic_rejected" : "custom_topic_empty",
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
        ...(body.clear_awaiting_topic_change_opener ? { awaitingTopicChangeOpener: false } : {}),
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

  app.get("/v1/admin/outreach/pending", { preHandler: serviceAuth }, async () => {
    const [lifecycle, phrases] = await Promise.all([
      app.store.listPendingLifecyclePackages(),
      app.store.listPendingLearnerPhrases(),
    ]);
    return {
      deliveries: [
        ...lifecycle.map((row) => ({
          type: "lifecycle_package" as const,
          id: row.id,
          user_id: row.userId,
          telegram_id: row.telegramId,
          ui_lang: row.uiLang,
          bubbles: row.bubbles,
        })),
        ...phrases.map((row) => ({
          type: "daily_phrase" as const,
          id: row.id,
          user_id: row.userId,
          telegram_id: row.telegramId,
          phrase_text: row.phraseText,
          translation: row.translation,
          examples: row.examples,
          ui_lang: row.uiLang,
          card_html: formatDailyPhraseCard({
            phraseText: row.phraseText,
            translation: row.translation ?? "",
            examples: row.examples ?? [],
            includeTip: true,
            uiLang: row.uiLang,
          }),
        })),
      ],
    };
  });
  app.post(
    "/v1/admin/outreach/:delivery_id/mark-delivered",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const { delivery_id } = z
        .object({ delivery_id: z.coerce.number().int() })
        .parse(request.params);
      const query = z
        .object({ type: z.enum(["lifecycle_package", "daily_phrase"]) })
        .parse(request.query);
      if (query.type === "lifecycle_package") {
        await app.store.markLifecyclePackageDelivered(delivery_id);
      } else {
        await app.store.markLearnerPhraseDelivered(delivery_id);
      }
      return reply.status(204).send();
    },
  );

  /** @deprecated Prefer GET /v1/admin/outreach/pending */
  app.get(
    "/v1/admin/phrase-of-the-day/pending-broadcast",
    { preHandler: serviceAuth },
    async () => {
      const [lifecycle, phrases] = await Promise.all([
        app.store.listPendingLifecyclePackages(),
        app.store.listPendingLearnerPhrases(),
      ]);
      return {
        deliveries: [
          ...lifecycle.map((row) => ({
            id: row.id,
            user_id: row.userId,
            telegram_id: row.telegramId,
            ui_lang: row.uiLang,
            bubbles: row.bubbles,
          })),
          ...phrases.map((row) => ({
            id: row.id,
            user_id: row.userId,
            telegram_id: row.telegramId,
            phrase_text: row.phraseText,
            translation: row.translation,
            examples: row.examples,
            ui_lang: row.uiLang,
            card_html: formatDailyPhraseCard({
              phraseText: row.phraseText,
              translation: row.translation ?? "",
              examples: row.examples ?? [],
              includeTip: true,
              uiLang: row.uiLang,
            }),
          })),
        ],
      };
    },
  );
  /** @deprecated Prefer POST /v1/admin/outreach/:id/mark-delivered */
  app.post(
    "/v1/admin/phrase-of-the-day/:phrase_id/mark-broadcasted",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const { phrase_id } = z.object({ phrase_id: z.coerce.number().int() }).parse(request.params);
      const lifecycle = await app.store.query<{ id: string }>(
        "SELECT id::text FROM lifecycle_outreach_packages WHERE id=$1",
        [phrase_id],
      );
      if (lifecycle.rows[0]) {
        await app.store.markLifecyclePackageDelivered(phrase_id);
      } else {
        await app.store.markLearnerPhraseDelivered(phrase_id);
      }
      return reply.status(204).send();
    },
  );
  app.post(
    "/v1/telegram/callback-query/phrase-feedback",
    { preHandler: serviceAuth },
    async (request, reply) => {
      const body = z
        .object({
          user_id: z.number().int().positive(),
          phrase_id: z.number().int(),
          action: z.enum(["more_like_this", "not_for_me"]),
        })
        .parse(request.body);
      const updated = await app.store.setLearnerPhraseFeedback(
        body.user_id,
        body.phrase_id,
        body.action,
      );
      if (!updated) {
        throw Object.assign(new Error("Daily Phrase not found"), { statusCode: 404 });
      }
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
    if (!(await allowPracticeOrSendPaywall(app, user_id, reply, request.id))) return;
    const lease = await app.practiceAdmission.tryAcquire(user_id);
    if (!lease) {
      return reply.status(409).send({
        detail: "I'm still working on your previous message. I'll be ready in a moment.",
        request_id: request.id,
      });
    }
    try {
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
      await recordPracticeFeedbackAnalytics(
        app,
        "slovely-rest",
        user_id,
        body.text,
        previous,
        result.correction,
      );
      return result;
    } finally {
      await lease.release();
    }
  });

  app.post("/v1/how-to-say", { preHandler: serviceAuth }, async (request, reply) => {
    const { user_id } = z
      .object({ user_id: z.coerce.number().int().positive() })
      .parse(request.query);
    const body = z.object({ text: z.string().min(1).max(4000) }).parse(request.body);
    if (!(await allowPracticeOrSendPaywall(app, user_id, reply, request.id))) return;
    const result = await app.howToSayService.lookup(user_id, body.text);
    await app.services.subscriptions.recordBillableUsage(user_id, "how_to_say");
    return result;
  });

  app.post("/v1/messages/opener", { preHandler: serviceAuth }, async (request, reply) => {
    const { user_id } = z
      .object({ user_id: z.coerce.number().int().positive() })
      .parse(request.query);
    if (!(await allowPracticeOrSendPaywall(app, user_id, reply, request.id))) return;
    const settings = await app.store.getSettings(user_id);
    const result = await app.messageService.opener(user_id);
    await app.services.analytics.record("opener.generated", "slovely-rest", user_id, {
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
    const usableText = Boolean(result.text?.trim());
    await app.store.recordOperationAttempt({
      userId: user_id,
      operation: "stt",
      status: usableText ? "success" : "fail",
      ...(usableText
        ? {}
        : { errorMessage: "STT produced no usable text" }),
      details: {
        provider: result.provider,
        model: result.model,
        fallback_triggered: chain?.fallback_triggered === true,
      },
    });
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
