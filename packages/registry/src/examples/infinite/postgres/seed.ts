/**
 * Create the `example_logs` table and fill it with the example's rows:
 *
 *   npx tsx app/example/postgres/seed.ts            5,000 rows over the last 7 days
 *   npx tsx app/example/postgres/seed.ts --follow   then a new row every second,
 *                                                   for live mode to pick up
 *
 * Reads DATABASE_URL like the route does.
 */
import type { DrizzleDB } from "@dtf/registry/lib/drizzle";
import { createRows } from "../data";
import type { ColumnSchema } from "../table-schema";
import { getDb } from "./db";
import { createLogsTable, logs, toInsert } from "./logs-table";

/** The generator's ids are fixed, so a second run would repeat them. */
function freshId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

/** Create the table if needed and insert `rows`, 1,000 per statement. */
export async function seed(db: DrizzleDB, rows: ColumnSchema[]) {
  for (const statement of createLogsTable) await db.execute(statement);
  for (let start = 0; start < rows.length; start += 1000) {
    await db
      .insert(logs)
      .values(rows.slice(start, start + 1000).map(toInsert))
      .onConflictDoNothing();
  }
}

async function main() {
  const db = getDb();
  const rows = createRows().map((row) => ({ ...row, uuid: freshId() }));
  await seed(db, rows);
  console.log(`Inserted ${rows.length} rows into example_logs.`);

  if (!process.argv.includes("--follow")) {
    await db.$client.end();
    return;
  }
  console.log("Inserting a row every second. Ctrl+C to stop.");
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const template = rows[Math.floor(Math.random() * rows.length)]!;
    try {
      await db
        .insert(logs)
        .values(toInsert({ ...template, uuid: freshId(), date: new Date() }));
    } catch (error) {
      // One failed insert (a restart, a network blip) should not end --follow.
      console.error(error instanceof Error ? error.message : error);
    }
  }
}

// Run only as a script, not when a test imports `seed`.
if (process.argv[1]?.endsWith("seed.ts")) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
