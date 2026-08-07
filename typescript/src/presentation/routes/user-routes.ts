import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";
import { allowPracticeOrSendPaywall } from "../../paywall-http.js";
import { PRACTICE_TOPICS, validateCustomTopic } from "../../topics.js";

const idParams = z.object({ user_id: z.coerce.number().int().positive() });
const telegramIdentity = z.object({
  telegram_id: z.number().int(),
  username: z.string().nullable().optional(),
  first_name: z.string().nullable().optional(),
});
const settingsPatch = z.object({
  level: z.enum(["beginner", "intermediate", "advanced", "native"]).optional(),
  topic: z.enum(PRACTICE_TOPICS).optional(),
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

export function registerUserRoutes(app: FastifyInstance, config: RestConfig): void {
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

  app.get("/v1/users/:user_id/practice-admission", { preHandler: serviceAuth }, async (request) => {
    const { user_id } = idParams.parse(request.params);
    return { active: await app.practiceAdmission.isActive(user_id) };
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
}
