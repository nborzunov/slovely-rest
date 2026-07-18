import { getTableConfig } from "drizzle-orm/pg-core";
import pg from "pg";

import * as schema from "../dist/schema.js";

const { Pool } = pg;
const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? "postgresql://slovely:slovely@127.0.0.1:5432/slovely",
});

try {
  const expected = new Map();
  for (const value of Object.values(schema)) {
    try {
      const table = getTableConfig(value);
      expected.set(table.name, new Set(table.columns.map((column) => column.name)));
    } catch {
      // Non-table schema exports are intentionally ignored.
    }
  }
  if (expected.size === 0) throw new Error("No Drizzle tables were discovered");

  const result = await pool.query(
    `SELECT table_name, column_name
       FROM information_schema.columns
      WHERE table_schema = 'public'`,
  );
  const actual = new Map();
  for (const row of result.rows) {
    const columns = actual.get(row.table_name) ?? new Set();
    columns.add(row.column_name);
    actual.set(row.table_name, columns);
  }

  const differences = [];
  for (const [table, columns] of expected) {
    if (!actual.has(table)) {
      differences.push(`missing table ${table}`);
      continue;
    }
    for (const column of columns) {
      if (!actual.get(table).has(column)) differences.push(`missing column ${table}.${column}`);
    }
  }
  if (differences.length > 0) throw new Error(`Live schema drift:\n- ${differences.join("\n- ")}`);
  console.log(`Live PostgreSQL schema matches ${expected.size} Drizzle tables`);
} finally {
  await pool.end();
}
