import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";
import { formatDailyPhraseCard } from "../../phrase-service.js";

export function registerSystemRoutes(app: FastifyInstance, config: RestConfig): void {
  const serviceAuth = serviceAuthenticator(config);

  app.get("/v1/features/:feature_key/evaluate", { preHandler: serviceAuth }, async (request) => {
    const { feature_key } = z.object({ feature_key: z.string() }).parse(request.params);
    const { user_id } = z.object({ user_id: z.coerce.number().int() }).parse(request.query);
    return { feature_key, ...(await app.services.rollouts.evaluate(user_id, feature_key)) };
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
