import { jwtVerify } from "jose";
import type { FastifyRequest } from "fastify";

import type { RestConfig } from "./config.js";

export type Principal =
  { kind: "service"; service: string } | { kind: "user"; userId: number; subject: string };

function bearer(request: FastifyRequest): string {
  const header = request.headers.authorization;
  if (!header?.startsWith("Bearer "))
    throw Object.assign(new Error("Missing bearer token"), { statusCode: 401 });
  return header.slice(7);
}

export function serviceAuthenticator(config: RestConfig) {
  return (request: FastifyRequest): Promise<void> => {
    const service = config.serviceTokens.get(bearer(request));
    if (!service) throw Object.assign(new Error("Invalid service token"), { statusCode: 401 });
    request.principal = { kind: "service", service };
    return Promise.resolve();
  };
}

export function userAuthenticator(config: RestConfig) {
  const secret = new TextEncoder().encode(config.jwtSecret);
  return async (request: FastifyRequest): Promise<void> => {
    const { payload } = await jwtVerify(bearer(request), secret, { algorithms: ["HS256"] });
    const userId = Number(payload.user_id ?? payload.sub);
    if (!Number.isSafeInteger(userId))
      throw Object.assign(new Error("Invalid user identity"), { statusCode: 401 });
    request.principal = { kind: "user", userId, subject: String(payload.sub ?? userId) };
  };
}

declare module "fastify" {
  interface FastifyRequest {
    principal?: Principal;
  }
}
