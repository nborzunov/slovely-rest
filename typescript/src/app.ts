import crypto from "node:crypto";

import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance } from "fastify";
import { ZodError } from "zod";

import type { RestConfig } from "./config.js";
import type { Database } from "./database.js";
import { createPlatformServices } from "./platform-services.js";
import { registerCoreRoutes } from "./routes.js";
import { registerAdminRoutes } from "./admin-routes.js";
import { registerPublicAuthRoutes } from "./public-auth.js";
import { registerUserRoutes } from "./user-routes.js";
import { Store } from "./store.js";

export function createApp(config: RestConfig, database: Database): FastifyInstance {
  const app = Fastify({
    logger: true,
    requestIdHeader: "x-request-id",
    genReqId: () => crypto.randomUUID(),
  });
  void app.register(cors, { origin: config.allowedOrigins, credentials: true });
  void app.register(multipart, { limits: { fileSize: 25 * 1024 * 1024 } });
  void app.register(rateLimit, { max: 300, timeWindow: "1 minute" });
  app.decorate("services", createPlatformServices(database.pool, config));
  app.decorate("store", new Store(database.db, database.pool));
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
    const message = error instanceof Error ? error.message : "Request failed";
    return reply.status(status).send({
      detail: status === 500 ? "Internal server error" : message,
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
    store: Store;
  }
}
