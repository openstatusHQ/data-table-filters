import { sql } from "drizzle-orm";
import { index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { ColumnSchema } from "../table-schema";

/**
 * The example's rows as a Postgres table: one column per schema key, with the
 * five timing phases flattened (`timing.dns` → `timing_dns`).
 */
export const logs = pgTable(
  "example_logs",
  {
    uuid: text("uuid").primaryKey(),
    date: timestamp("date", { withTimezone: true, mode: "date" }).notNull(),
    level: text("level").notNull(),
    status: integer("status").notNull(),
    method: text("method").notNull(),
    pathname: text("pathname").notNull(),
    region: text("region").notNull(),
    latency: integer("latency").notNull(),
    timingDns: integer("timing_dns").notNull(),
    timingConnection: integer("timing_connection").notNull(),
    timingTls: integer("timing_tls").notNull(),
    timingTtfb: integer("timing_ttfb").notNull(),
    timingTransfer: integer("timing_transfer").notNull(),
  },
  (table) => [index("example_logs_date_idx").on(table.date, table.uuid)],
);

/**
 * The same table as SQL, so `seed.ts` can create it without a migration
 * tool. One statement each: a prepared query runs only one. Keep it in step
 * with `logs` above; a test checks they agree.
 */
export const createLogsTable = [
  sql`CREATE TABLE IF NOT EXISTS example_logs (
    uuid text PRIMARY KEY,
    date timestamptz NOT NULL,
    level text NOT NULL,
    status integer NOT NULL,
    method text NOT NULL,
    pathname text NOT NULL,
    region text NOT NULL,
    latency integer NOT NULL,
    timing_dns integer NOT NULL,
    timing_connection integer NOT NULL,
    timing_tls integer NOT NULL,
    timing_ttfb integer NOT NULL,
    timing_transfer integer NOT NULL
  )`,
  sql`CREATE INDEX IF NOT EXISTS example_logs_date_idx ON example_logs (date, uuid)`,
];

/** Schema keys on the left, table columns on the right. */
export const columnMapping = {
  uuid: logs.uuid,
  date: logs.date,
  level: logs.level,
  status: logs.status,
  method: logs.method,
  pathname: logs.pathname,
  region: logs.region,
  latency: logs.latency,
  "timing.dns": logs.timingDns,
  "timing.connection": logs.timingConnection,
  "timing.tls": logs.timingTls,
  "timing.ttfb": logs.timingTtfb,
  "timing.transfer": logs.timingTransfer,
};

/** One example row as an insert into `logs`. */
export function toInsert(row: ColumnSchema): typeof logs.$inferInsert {
  return {
    uuid: row.uuid,
    date: row.date,
    level: row.level,
    status: row.status,
    method: row.method,
    pathname: row.pathname,
    region: row.region,
    latency: row.latency,
    timingDns: row["timing.dns"],
    timingConnection: row["timing.connection"],
    timingTls: row["timing.tls"],
    timingTtfb: row["timing.ttfb"],
    timingTransfer: row["timing.transfer"],
  };
}
