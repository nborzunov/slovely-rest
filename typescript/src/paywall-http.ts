import type { FastifyInstance, FastifyReply } from "fastify";

import { PaywallError } from "./subscription-service.js";

/** Returns true when practice is allowed; sends 403 paywall and returns false when blocked. */
export async function allowPracticeOrSendPaywall(
  app: FastifyInstance,
  userId: number,
  reply: FastifyReply,
  requestId: string,
): Promise<boolean> {
  try {
    await app.services.subscriptions.assertCanPractice(userId);
    return true;
  } catch (error) {
    if (error instanceof PaywallError) {
      reply.status(403).send({ ...error.payload, request_id: requestId });
      return false;
    }
    throw error;
  }
}
