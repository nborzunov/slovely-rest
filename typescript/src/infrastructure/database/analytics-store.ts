import { BaseStore } from "./base-store.js";
import { operationAttempts } from "../../domain/schema.js";
import {
  mergeReliabilityCounts,
  type FinalizeOperationAttemptInput,
  type OperationAttemptInput,
  type ReliabilityFailure,
  type ReliabilityOperationSummary,
} from "../../tracked-operations.js";

export class AnalyticsStore extends BaseStore {
  async lastCompletedPracticeAt(userId: number): Promise<Date | null> {
    const practice = await this.pool.query<{ completed_at: Date | null }>(
      `SELECT completed_at
       FROM practice_turns
       WHERE user_id = $1 AND status = 'completed' AND completed_at IS NOT NULL
       ORDER BY completed_at DESC
       LIMIT 1`,
      [userId],
    );
    return practice.rows[0]?.completed_at ?? null;
  }

  async thirtyDayPracticeRetention(now = new Date()): Promise<{
    eligible: number;
    retained: number;
    rate: number | null;
  }> {
    const windowEnd = now;
    const windowStart = new Date(now.getTime() - 30 * 86_400_000);
    const cohortStart = new Date(now.getTime() - 60 * 86_400_000);
    const cohortEnd = new Date(now.getTime() - 30 * 86_400_000);
    const result = await this.pool.query<{ eligible: string; retained: string }>(
      `WITH cohort AS (
         SELECT DISTINCT user_id
         FROM practice_turns
         WHERE status = 'completed'
           AND completed_at >= $1
           AND completed_at < $2
       ),
       retained AS (
         SELECT DISTINCT c.user_id
         FROM cohort c
         INNER JOIN practice_turns pt
           ON pt.user_id = c.user_id
          AND pt.status = 'completed'
          AND pt.completed_at >= $3
          AND pt.completed_at <= $4
       )
       SELECT
         (SELECT COUNT(*)::text FROM cohort) AS eligible,
         (SELECT COUNT(*)::text FROM retained) AS retained`,
      [cohortStart, cohortEnd, windowStart, windowEnd],
    );
    const eligible = Number(result.rows[0]?.eligible ?? 0);
    const retained = Number(result.rows[0]?.retained ?? 0);
    return {
      eligible,
      retained,
      rate: eligible === 0 ? null : retained / eligible,
    };
  }

  query<Row extends Record<string, unknown>>(sql: string, values: unknown[] = []) {
    return this.pool.query<Row>(sql, values);
  }

  async getOverviewProductPulse(days = 7): Promise<{
    recentlyActiveLearners: number;
    practiceTurns: number;
    activeSubscriptions: number;
    newSubscriptions: number;
  }> {
    const since = new Date(Date.now() - days * 86_400_000);
    const result = await this.pool.query<{
      recently_active_learners: number;
      practice_turns: number;
      active_subscriptions: number;
      new_subscriptions: number;
    }>(
      `SELECT
         (SELECT COUNT(DISTINCT user_id)::int
            FROM chat_turns
           WHERE created_at >= $1) AS recently_active_learners,
         (SELECT COUNT(*)::int
            FROM chat_turns
           WHERE created_at >= $1) AS practice_turns,
         (SELECT COUNT(*)::int
            FROM subscriptions
           WHERE status = 'active'
             AND expires_at > NOW()) AS active_subscriptions,
         (SELECT COUNT(*)::int
            FROM subscriptions
           WHERE created_at >= $1) AS new_subscriptions`,
      [since],
    );
    const row = result.rows[0];
    return {
      recentlyActiveLearners: Number(row?.recently_active_learners ?? 0),
      practiceTurns: Number(row?.practice_turns ?? 0),
      activeSubscriptions: Number(row?.active_subscriptions ?? 0),
      newSubscriptions: Number(row?.new_subscriptions ?? 0),
    };
  }

  async countOpenOperationFailures(hours = 24): Promise<number> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const result = await this.pool.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM operation_attempts
       WHERE status = 'fail' AND created_at >= $1`,
      [since],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async recordOperationAttempt(input: OperationAttemptInput): Promise<void> {
    await this.db.insert(operationAttempts).values({
      userId: input.userId ?? null,
      operation: input.operation,
      status: input.status,
      errorMessage: input.errorMessage ?? null,
      details: input.details ?? {},
      createdAt: new Date(),
    });
  }

  async finalizeOperationAttempt(input: FinalizeOperationAttemptInput): Promise<void> {
    const patchDetails = input.details ?? {};
    if (input.sessionId) {
      const updated = await this.pool.query<{ id: number }>(
        `UPDATE operation_attempts
         SET status = $1,
             error_message = $2,
             details = COALESCE(details, '{}'::jsonb) || $3::jsonb
         WHERE id = (
           SELECT id FROM operation_attempts
           WHERE operation = $4
             AND status = 'started'
             AND details->>'session_id' = $5
           ORDER BY created_at DESC
           LIMIT 1
         )
         RETURNING id`,
        [
          input.status,
          input.errorMessage ?? null,
          JSON.stringify(patchDetails),
          input.operation,
          input.sessionId,
        ],
      );
      if (updated.rows[0]) return;
    }
    await this.recordOperationAttempt({
      userId: input.userId ?? null,
      operation: input.operation,
      status: input.status,
      errorMessage: input.errorMessage ?? null,
      details: {
        ...patchDetails,
        ...(input.sessionId ? { session_id: input.sessionId } : {}),
      },
    });
  }

  async getReliabilitySummary(hours = 24): Promise<ReliabilityOperationSummary[]> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const result = await this.pool.query<{
      operation: string;
      attempts: number;
      successes: number;
      failures: number;
    }>(
      `SELECT operation,
              COUNT(*)::int AS attempts,
              COUNT(*) FILTER (WHERE status = 'success')::int AS successes,
              COUNT(*) FILTER (WHERE status = 'fail')::int AS failures
       FROM operation_attempts
       WHERE created_at >= $1
       GROUP BY operation`,
      [since],
    );
    return mergeReliabilityCounts(result.rows);
  }

  async listReliabilityFailures(
    operation: string,
    hours = 24,
    page = 1,
    limit = 50,
  ): Promise<{ failures: ReliabilityFailure[]; total: number }> {
    const since = new Date(Date.now() - hours * 3_600_000);
    const offset = (page - 1) * limit;
    const [rows, count] = await Promise.all([
      this.pool.query<{
        id: number;
        user_id: number | null;
        operation: string;
        error_message: string | null;
        details: Record<string, unknown> | null;
        created_at: Date;
      }>(
        `SELECT id, user_id, operation, error_message, details, created_at
         FROM operation_attempts
         WHERE operation = $1 AND status = 'fail' AND created_at >= $2
         ORDER BY created_at DESC
         LIMIT $3 OFFSET $4`,
        [operation, since, limit, offset],
      ),
      this.pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count
         FROM operation_attempts
         WHERE operation = $1 AND status = 'fail' AND created_at >= $2`,
        [operation, since],
      ),
    ]);
    return {
      failures: rows.rows.map((row) => ({
        id: row.id,
        user_id: row.user_id,
        operation: row.operation,
        error_message: row.error_message,
        details: row.details ?? {},
        created_at: row.created_at.toISOString(),
      })),
      total: Number(count.rows[0]?.count ?? 0),
    };
  }
}
