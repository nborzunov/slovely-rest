import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import type { RestConfig } from "../../config.js";

export type Database = { pool: Pool; db: NodePgDatabase };

export function createDatabase(config: RestConfig): Database {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    min: config.poolMin,
    max: config.poolMax,
  });
  return { pool, db: drizzle(pool) };
}

export async function checkMigrationState(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ exists: boolean }>(
    "SELECT to_regclass('public.alembic_version') IS NOT NULL AS exists",
  );
  return result.rows[0]?.exists ?? false;
}
