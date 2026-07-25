import type { Pool } from "pg";

const STALE_AFTER_MS = 10 * 60 * 1000;

export type PracticeAdmissionLease = {
  release(): Promise<void>;
};

export class PracticeAdmission {
  private readonly localActiveUsers = new Set<number>();

  constructor(private readonly pool: Pool) {}

  async isActive(userId: number): Promise<boolean> {
    if (typeof this.pool.connect !== "function") return this.localActiveUsers.has(userId);

    await this.deleteStale();
    const result = await this.pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM practice_admissions WHERE user_id = $1",
      [userId],
    );
    return Number(result.rows[0]?.count ?? 0) > 0;
  }

  async tryAcquire(userId: number): Promise<PracticeAdmissionLease | null> {
    if (typeof this.pool.connect !== "function") return this.tryAcquireLocal(userId);

    await this.deleteStale();
    const result = await this.pool.query<{ user_id: string }>(
      `INSERT INTO practice_admissions (user_id, acquired_at)
       VALUES ($1, NOW())
       ON CONFLICT (user_id) DO NOTHING
       RETURNING user_id`,
      [userId],
    );
    if (!result.rows[0]) return null;
    return {
      release: async () => {
        await this.pool.query("DELETE FROM practice_admissions WHERE user_id = $1", [userId]);
      },
    };
  }

  private async deleteStale(): Promise<void> {
    const staleBefore = new Date(Date.now() - STALE_AFTER_MS);
    await this.pool.query("DELETE FROM practice_admissions WHERE acquired_at < $1", [staleBefore]);
  }

  private tryAcquireLocal(userId: number): PracticeAdmissionLease | null {
    if (this.localActiveUsers.has(userId)) return null;
    this.localActiveUsers.add(userId);
    return {
      release: async () => {
        this.localActiveUsers.delete(userId);
      },
    };
  }
}
