import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Pool } from "pg";

/** Drizzle over a node-postgres pool; `$client` is the pool. */
export type Db = NodePgDatabase & { $client: Pool };

let db: Db | undefined;

/**
 * The database the example reads, from `DATABASE_URL`. Created on first use,
 * so importing the route does not need the variable (a build, say).
 */
export function getDb(): Db {
  if (!db) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error(
        "Set DATABASE_URL to a Postgres connection string, e.g. postgres://user:password@localhost:5432/postgres",
      );
    }
    db = drizzle(connectionString);
  }
  return db;
}
