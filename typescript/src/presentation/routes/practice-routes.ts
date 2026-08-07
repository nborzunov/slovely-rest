import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";
import { allowPracticeOrSendPaywall } from "../../paywall-http.js";
import { recordPracticeFeedbackAnalytics } from "../../practice-feedback-analytics.js";

export function registerPracticeRoutes(app: FastifyInstance, config: RestConfig): void {
  const serviceAuth = serviceAuthenticator(config);

  app.post("/v1/messages", { preHandler: serviceAuth }, async (request, reply) => {
    const { user_id } = z
      .object({ user_id: z.coerce.number().int().positive() })
      .parse(request.query);
    const body = z
      .object({
        text: z.string().min(1).max(4000),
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
      const result = await app.messageService.practice(user_id, body.text, body.input_source);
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
}
