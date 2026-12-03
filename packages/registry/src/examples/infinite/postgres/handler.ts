import {
  createDrizzleHandler,
  type DrizzleDB,
  type DrizzleQueryScope,
} from "@dtf/registry/lib/drizzle";
import { defineFilters } from "@dtf/registry/lib/filters";
import { sql } from "drizzle-orm";
import { LEVELS, tableSchema } from "../table-schema";
import { columnMapping, logs } from "./logs-table";

/**
 * The same filters, facets and cursor the in-memory example route computes,
 * answered by Postgres. Takes the database so tests can pass PGlite.
 */
export function createLogsHandler(db: DrizzleDB) {
  return createDrizzleHandler({
    db,
    table: logs,
    filters: defineFilters(tableSchema.definition),
    columnMapping,
    cursorColumn: "date",
    // `uuid` is the primary key, so it is also the default tiebreak; named
    // here so the order stays defined if the key ever changes.
    tiebreakColumn: "uuid",
  });
}

export type ChartPoint = { timestamp: number } & Record<
  (typeof LEVELS)[number],
  number
>;

/**
 * Rows per level in each `scope.bucketMs` bucket, over the same filtered set
 * the handler queried. Every bucket carries a count for every level (0 when
 * absent), so the chart's series stay stable.
 */
export async function timelineChart(
  scope: DrizzleQueryScope,
): Promise<ChartPoint[]> {
  const { range, bucketMs, where } = scope;
  if (!range) return [];
  const seconds = Math.max(1, Math.floor(bucketMs / 1000));

  const counts = LEVELS.map(
    (level) =>
      sql`COUNT(*) FILTER (WHERE ${logs.level} = ${level})::int AS ${sql.identifier(level)}`,
  );
  const result = await scope.db.execute(
    sql`SELECT
        date_bin(${`${seconds} seconds`}::interval, ${logs.date}, ${range.from.toISOString()}::timestamptz) AS bucket,
        ${sql.join(counts, sql`, `)}
      FROM ${logs}
      ${where ? sql`WHERE ${where}` : sql``}
      GROUP BY bucket
      ORDER BY bucket ASC`,
  );
  // node-postgres and PGlite answer `{ rows }`; some drivers an array.
  const rows = (
    Array.isArray(result) ? result : (result as { rows: unknown[] }).rows
  ) as Record<string, unknown>[];

  return rows.map((row) => {
    const point = { timestamp: new Date(row.bucket as string).getTime() };
    for (const level of LEVELS) {
      (point as Record<string, number>)[level] = Number(row[level] ?? 0);
    }
    return point as ChartPoint;
  });
}
