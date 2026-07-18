import type { FastifyInstance } from "fastify";
import { z } from "zod";

import { userAuthenticator } from "./auth.js";
import type { RestConfig } from "./config.js";
import { PaywallError } from "./subscription-service.js";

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
    try {
      await app.services.subscriptions.assertCanPractice(userId);
    } catch (error) {
      if (error instanceof PaywallError) {
        return reply.status(403).send({ ...error.payload, request_id: request.id });
      }
      throw error;
    }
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
    if (
      previous?.correction &&
      typeof previous.correction === "object" &&
      (((previous.correction as { mistakes?: unknown[] }).mistakes?.length ?? 0) > 0 ||
        Boolean((previous.correction as { fluency_tip?: unknown }).fluency_tip))
    ) {
      await app.services.analytics.record(
        "conversation.continued_after_feedback",
        "chatty-web",
        userId,
        {},
      );
      const previousCorrection = previous.correction as {
        corrected?: string;
        fluency_tip?: { suggestion?: string };
      };
      const learner = body.text.trim().toLowerCase();
      const targets = [previousCorrection.corrected, previousCorrection.fluency_tip?.suggestion]
        .filter((value): value is string => Boolean(value))
        .map((value) => value.trim().toLowerCase());
      if (
        targets.some(
          (target) => learner === target || learner.includes(target) || target.includes(learner),
        )
      ) {
        await app.services.analytics.record("feedback.repeat_detected", "chatty-web", userId, {});
      }
    }
    if (result.correction) {
      const hasMistakes = result.correction.mistakes.length > 0;
      const hasFluencyTip = Boolean(result.correction.fluency_tip);
      if (hasMistakes) {
        await app.services.analytics.record("correction.shown", "chatty-web", userId, {
          mistake_count: result.correction.mistakes.length,
        });
      }
      if (hasFluencyTip) {
        await app.services.analytics.record("fluency_tip.shown", "chatty-web", userId, {});
      }
      if (hasMistakes || hasFluencyTip) {
        await app.services.analytics.record("repeat_nudge.shown", "chatty-web", userId, {
          has_mistakes: hasMistakes,
          has_fluency_tip: hasFluencyTip,
        });
      }
    }
    return result;
  });

  app.post("/v1/me/messages/opener", { preHandler: userAuth }, async (request) => {
    const userId = requireUserId(request);
    const settings = await app.store.getSettings(userId);
    const result = await app.messageService.opener(userId);
    await app.services.analytics.record("opener.generated", "chatty-web", userId, {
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
