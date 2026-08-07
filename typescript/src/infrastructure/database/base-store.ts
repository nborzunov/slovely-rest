import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

export class BaseStore {
  constructor(
    public readonly db: NodePgDatabase,
    public readonly pool: Pool,
    public readonly historyLimit = 20,
  ) {}
}
