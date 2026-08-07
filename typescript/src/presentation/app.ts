import crypto from "node:crypto";

import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";

import type { RestConfig } from "../infrastructure/config.js";
import type { Database } from "../database.js";
import type { HowToSayService } from "../application/how-to-say-service.js";
import { clientFacingDetail } from "../http-errors.js";
import type { LifecycleService } from "../application/lifecycle-service.js";
import type { MessageService } from "../message-service.js";
import type { PhraseService } from "../application/phrase-service.js";
import { PracticeAdmission } from "../practice-admission.js";
import { createPlatformServices } from "../platform-services.js";
import { registerCoreRoutes } from "../routes.js";
import { registerAdminRoutes } from "../admin-routes.js";
import { registerPublicAuthRoutes } from "../public-auth.js";
import { registerUserRoutes } from "../user-routes.js";
import type { SttProvider } from "../speech.js";
import { Store, type StorePort } from "../store.js";

type MessageServicePort = Pick<MessageService, "practice" | "opener">;
type HowToSayServicePort = Pick<HowToSayService, "lookup">;

/** Domain modules injected at the composition seam (prod and tests share this interface). */
export type AppDomainDeps = {
  messageService?: MessageService | MessageServicePort;
  phraseService?: PhraseService;
  howToSayService?: HowToSayService | HowToSayServicePort;
  lifecycleService?: LifecycleService;
  stt?: SttProvider;
  store?: StorePort;
  services?: ReturnType<typeof createPlatformServices>;
};

export function createApp(
  config: RestConfig,
  database: Database,
  domain: AppDomainDeps = {},
): FastifyInstance {
  const app = Fastify({
    logger: true,
    requestIdHeader: "x-request-id",
    genReqId: () => crypto.randomUUID(),
  });
  void app.register(cors, { origin: config.allowedOrigins, credentials: true });
  void app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });
  void app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  const store = domain.store ?? new Store(database.db, database.pool);
  app.decorate("store", store);
  app.decorate("practiceAdmission", new PracticeAdmission(database.pool));
  app.decorate("services", domain.services ?? createPlatformServices(database.pool, config, store));
  if (domain.messageService) app.decorate("messageService", domain.messageService);
  if (domain.phraseService) app.decorate("phraseService", domain.phraseService);
  if (domain.howToSayService) app.decorate("howToSayService", domain.howToSayService);
  if (domain.lifecycleService) app.decorate("lifecycleService", domain.lifecycleService);
  if (domain.stt) app.decorate("stt", domain.stt);
  registerCoreRoutes(app, config);
  registerAdminRoutes(app, config);
  registerPublicAuthRoutes(app, config);
  registerUserRoutes(app, config);

  app.addHook("onRequest", async (request, reply) => {
    reply.header("x-request-id", request.id);
  });
  app.setErrorHandler((error: unknown, request, reply) => {
    request.log.error({ err: error, requestId: request.id }, "request failed");
    if (error instanceof ZodError) {
      return reply.status(422).send({
        detail: "Validation Error",
        issues: error.issues,
        request_id: request.id,
      });
    }
    const candidate =
      typeof error === "object" && error !== null && "statusCode" in error
        ? error.statusCode
        : undefined;
    const status = typeof candidate === "number" && candidate >= 400 ? candidate : 500;
    return reply.status(status).send({
      detail: clientFacingDetail(error, status),
      request_id: request.id,
    });
  });

  app.get("/health", () => ({ status: "ok", service: "slovely-rest" }));
  app.get("/ready", async (_request, reply) => {
    try {
      await database.pool.query("SELECT 1");
      return { status: "ready", database: "ok" };
    } catch {
      return reply.status(503).send({ status: "degraded", database: "unavailable" });
    }
  });
  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    services: ReturnType<typeof createPlatformServices>;
    store: StorePort;
    practiceAdmission: PracticeAdmission;
    messageService: MessageService | MessageServicePort;
    phraseService: PhraseService;
    howToSayService: HowToSayService | HowToSayServicePort;
    lifecycleService: LifecycleService;
    stt: SttProvider;
  }
}
