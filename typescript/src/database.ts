import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolClient } from "pg";

import type { RestConfig } from "./config.js";

export type Database = { pool: Pool; db: NodePgDatabase };

export function createDatabase(config: RestConfig): Database {
  const pool = new Pool({
    connectionString: config.databaseUrl,
    min: config.poolMin,
    max: config.poolMax,
  });
  return { pool, db: drizzle(pool) };
}

export async function inTransaction<T>(
  pool: Pool,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function checkMigrationState(pool: Pool): Promise<boolean> {
  const result = await pool.query<{ exists: boolean }>(
    "SELECT to_regclass('public.alembic_version') IS NOT NULL AS exists",
  );
  return result.rows[0]?.exists ?? false;
}
