import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { userAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { allowPracticeOrSendPaywall } from "./paywall-http.js";
import { recordPracticeFeedbackAnalytics } from "./practice-feedback-analytics.js";

const practiceBody = z.object({
  text: z.string().min(1).max(4000),
  correction_mode: z.enum(["comprehensive", "critical"]),
  input_source: z.enum(["text", "voice"]).default("text"),
});

function requireUserId(request: { principal?: { kind: string; userId?: number } }): number {
  if (request.principal?.kind !== "user" || request.principal.userId === undefined) {
    throw Object.assign(new Error("Unauthorized"), { statusCode: 401 });
  }
  return request.principal.userId;
}

export function registerUserRoutes(app: FastifyInstance, config: RestConfig): void {
  const userAuth = userAuthenticator(config);

  app.post("/v1/me/messages", { preHandler: userAuth }, async (request, reply) => {
    const userId = requireUserId(request);
    const body = practiceBody.parse(request.body);
    if (!(await allowPracticeOrSendPaywall(app, userId, reply, request.id))) return;
    const previous = await app.store.getLatestChatTurn(userId);
    const result = await app.messageService.practice(
      userId,
      body.text,
      body.correction_mode,
      body.input_source,
    );
    await app.services.subscriptions.recordBillableUsage(
      userId,
      body.input_source === "voice" ? "voice_message" : "message",
    );
    await recordPracticeFeedbackAnalytics(
      app,
      "slovely-web",
      userId,
      body.text,
      previous,
      result.correction,
    );
    return result;
  });

  app.post("/v1/me/how-to-say", { preHandler: userAuth }, async (request, reply) => {
    const userId = requireUserId(request);
    const body = z.object({ text: z.string().min(1).max(4000) }).parse(request.body);
    if (!(await allowPracticeOrSendPaywall(app, userId, reply, request.id))) return;
    const result = await app.howToSayService.lookup(userId, body.text);
    await app.services.subscriptions.recordBillableUsage(userId, "how_to_say");
    return result;
  });

  app.post("/v1/me/messages/opener", { preHandler: userAuth }, async (request, reply) => {
    const userId = requireUserId(request);
    if (!(await allowPracticeOrSendPaywall(app, userId, reply, request.id))) return;
    const settings = await app.store.getSettings(userId);
    const result = await app.messageService.opener(userId);
    await app.services.analytics.record("opener.generated", "slovely-web", userId, {
      topic: settings.sessionTopicText ? "custom" : settings.topic,
      custom: Boolean(settings.sessionTopicText),
    });
    return result;
  });

  app.post("/v1/me/voice/transcribe", { preHandler: userAuth }, async (request) => {
    const userId = requireUserId(request);
    const file = await request.file();
    if (!file) throw Object.assign(new Error("Voice file is required"), { statusCode: 422 });
    const bytes = new Uint8Array(await file.toBuffer());
    if (bytes.byteLength > 20_000_000) {
      throw Object.assign(new Error("Voice file is too large"), { statusCode: 413 });
    }
    const history = await app.store.getHistory(userId);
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
      [userId, result.model, bytes.byteLength, result.latencyMs, request.id],
    );
    const chain =
      result.rawResponse && typeof result.rawResponse === "object"
        ? (result.rawResponse as Record<string, unknown>)
        : undefined;
    const usableText = Boolean(result.text?.trim());
    await app.store.recordOperationAttempt({
      userId,
      operation: "stt",
      status: usableText ? "success" : "fail",
      ...(usableText ? {} : { errorMessage: "STT produced no usable text" }),
      details: {
        provider: result.provider,
        model: result.model,
        fallback_triggered: chain?.fallback_triggered === true,
      },
    });
    return {
      text: result.text,
      latency_ms: result.latencyMs,
      provider: result.provider,
      model: result.model,
    };
  });

  app.get("/v1/me/subscription/checkout", { preHandler: userAuth }, async (request, reply) => {
    const userId = requireUserId(request);
    if (await app.services.subscriptions.isPremium(userId)) {
      return reply.status(409).send({
        detail: "This account already has an active subscription.",
        managed_elsewhere: true,
      });
    }
    const checkout_url = await app.services.subscriptions.createCheckoutSession(userId);
    if (!checkout_url) {
      return reply.status(503).send({ detail: "Subscription checkout is unavailable" });
    }
    return { checkout_url };
  });
}
