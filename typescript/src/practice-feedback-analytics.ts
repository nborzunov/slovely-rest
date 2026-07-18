import type { FastifyInstance } from "fastify";

function correctionHasFeedback(correction: unknown): boolean {
  if (!correction || typeof correction !== "object") return false;
  const value = correction as { mistakes?: unknown[]; fluency_tip?: unknown };
  return (Array.isArray(value.mistakes) && value.mistakes.length > 0) || Boolean(value.fluency_tip);
}

function normalizeComparable(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

export async function recordPracticeFeedbackAnalytics(
  app: FastifyInstance,
  sourceService: string,
  userId: number,
  learnerText: string,
  previous: Awaited<ReturnType<FastifyInstance["store"]["getLatestChatTurn"]>>,
  correction: {
    mistakes?: unknown[];
    fluency_tip?: unknown;
    corrected?: string;
  } | null,
): Promise<void> {
  if (previous && correctionHasFeedback(previous.correction)) {
    await app.services.analytics.record(
      "conversation.continued_after_feedback",
      sourceService,
      userId,
      {},
    );
    const previousCorrection =
      previous.correction && typeof previous.correction === "object"
        ? (previous.correction as { corrected?: string; fluency_tip?: { suggestion?: string } })
        : null;
    const targets = [
      previousCorrection?.corrected,
      previousCorrection?.fluency_tip?.suggestion,
    ].filter((value): value is string => Boolean(value));
    const learner = normalizeComparable(learnerText);
    if (
      targets.some((target) => {
        const comparableTarget = normalizeComparable(target);
        return (
          learner === comparableTarget ||
          learner.includes(comparableTarget) ||
          comparableTarget.includes(learner)
        );
      })
    ) {
      await app.services.analytics.record("feedback.repeat_detected", sourceService, userId, {});
    }
  }
  if (!correction) return;
  const hasMistakes = Array.isArray(correction.mistakes) && correction.mistakes.length > 0;
  const hasFluencyTip = Boolean(correction.fluency_tip);
  if (hasMistakes) {
    await app.services.analytics.record("correction.shown", sourceService, userId, {
      mistake_count: correction.mistakes?.length ?? 0,
    });
  }
  if (hasFluencyTip) {
    await app.services.analytics.record("fluency_tip.shown", sourceService, userId, {});
  }
  if (hasMistakes || hasFluencyTip) {
    await app.services.analytics.record("repeat_nudge.shown", sourceService, userId, {
      has_mistakes: hasMistakes,
      has_fluency_tip: hasFluencyTip,
    });
  }
}
