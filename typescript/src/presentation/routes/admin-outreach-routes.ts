import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { serviceAuthenticator } from "../../auth.js";
import type { RestConfig } from "../../config.js";

export function registerAdminOutreachRoutes(app: FastifyInstance, config: RestConfig): void {
  const service = serviceAuthenticator(config);
  const admin = async (request: FastifyRequest): Promise<void> => {
    await service(request);
    if (
      request.principal?.kind !== "service" ||
      !["admin", "internal"].includes(request.principal.service)
    ) {
      throw Object.assign(new Error("Admin service identity required"), { statusCode: 403 });
    }
  };

  app.get("/v1/admin/daily-phrases", { preHandler: admin }, async () => ({
    phrases: (
      await app.store.query("SELECT * FROM phrase_of_the_day ORDER BY date_sent DESC, id DESC")
    ).rows,
  }));
  
  /** @deprecated Prefer GET /v1/admin/daily-phrases */
  app.get("/v1/admin/phrase-of-the-day", { preHandler: admin }, async () => ({
    phrases: (
      await app.store.query("SELECT * FROM phrase_of_the_day ORDER BY date_sent DESC, id DESC")
    ).rows,
  }));
  
  app.post("/v1/admin/outreach/trigger", { preHandler: admin }, async (request) => {
    const query = z.object({ force: z.coerce.boolean().optional() }).parse(request.query ?? {});
    if (query.force === true) {
      if (!app.phraseService) {
        throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
      }
      return app.phraseService.deliverDailyPhrases(new Date(), { force: true });
    }
    if (app.lifecycleService) {
      return app.lifecycleService.deliverMorningOutreach(new Date());
    }
    if (!app.phraseService) {
      throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
    }
    return app.phraseService.deliverDailyPhrases(new Date());
  });
  
  /** @deprecated Prefer POST /v1/admin/outreach/trigger */
  app.post("/v1/admin/phrase-of-the-day/trigger", { preHandler: admin }, async (request) => {
    const query = z.object({ force: z.coerce.boolean().optional() }).parse(request.query ?? {});
    if (query.force === true) {
      if (!app.phraseService) {
        throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
      }
      return app.phraseService.deliverDailyPhrases(new Date(), { force: true });
    }
    if (app.lifecycleService) {
      return app.lifecycleService.deliverMorningOutreach(new Date());
    }
    if (!app.phraseService) {
      throw Object.assign(new Error("Phrase service unavailable"), { statusCode: 503 });
    }
    return app.phraseService.deliverDailyPhrases(new Date());
  });
}
