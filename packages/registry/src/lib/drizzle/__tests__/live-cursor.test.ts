import { defineFilters, type FilterSpec } from "@dtf/registry/lib/filters";
import { sql } from "drizzle-orm";
import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createDrizzleHandler } from "../handler";
import type { ColumnMapping } from "../types";
import { createPgliteDb, type PgliteDb } from "./pglite";

/**
 * Live mode polls `direction=prev` from the newest loaded row. When a poll
 * finds nothing, the next poll has to start from the same cursor.
 *
 * The handler used to answer an empty page with `prevCursor: Date.now()`, so
 * the client's next poll started from "now". A row stamped before that instant
 * but visible only after the poll ran — a transaction committing late, or an
 * app that sets `date` before it inserts — fell behind the cursor and was
 * skipped forever. The Tinybird handler answers the same contract: an empty
 * page keeps the request cursor, and only a request without one gets `now`.
 */

const events = pgTable("live_events", {
  id: integer("id").primaryKey(),
  level: text("level").notNull(),
  date: timestamp("date", { withTimezone: true }).notNull(),
});

const mapping: ColumnMapping = {
  id: events.id,
  level: events.level,
  date: events.date,
};

const specs: readonly FilterSpec[] = [
  { key: "level", type: "checkbox", kind: "string" },
];

const NEWEST = new Date("2020-01-01T10:00:00Z");

async function seed(): Promise<PgliteDb> {
  const db = createPgliteDb();
  await db.execute(
    sql`CREATE TABLE live_events (
      id integer PRIMARY KEY,
      level text NOT NULL,
      date timestamptz NOT NULL
    )`,
  );
  await db.insert(events).values([
    { id: 1, level: "info", date: new Date(NEWEST.getTime() - 2000) },
    { id: 2, level: "info", date: new Date(NEWEST.getTime() - 1000) },
    { id: 3, level: "error", date: NEWEST },
  ]);
  return db;
}

function handlerFor(db: PgliteDb) {
  return createDrizzleHandler({
    db,
    table: events,
    filters: defineFilters(specs),
    columnMapping: mapping,
    cursorColumn: "date",
  });
}

describe("live polling — an empty prev page keeps its cursor", () => {
  it("answers an empty `direction: prev` page with the request cursor", async () => {
    const handler = handlerFor(await seed());

    const result = await handler.execute({
      direction: "prev",
      cursor: NEWEST,
    });

    expect(result.data).toEqual([]);
    expect(result.prevCursor).toBe(NEWEST.getTime());
  });

  it("keeps a numeric request cursor as-is", async () => {
    const handler = handlerFor(await seed());

    const result = await handler.execute({
      direction: "prev",
      cursor: NEWEST.getTime(),
    });

    expect(result.data).toEqual([]);
    expect(result.prevCursor).toBe(NEWEST.getTime());
  });

  it("keeps the cursor when a filter empties the page", async () => {
    const handler = handlerFor(await seed());
    const cursor = new Date(NEWEST.getTime() - 3000);

    const result = await handler.execute({
      direction: "prev",
      cursor,
      level: ["warning"],
    });

    expect(result.data).toEqual([]);
    expect(result.prevCursor).toBe(cursor.getTime());
  });

  it("falls back to now only when the request had no cursor", async () => {
    const handler = handlerFor(await seed());

    const before = Date.now();
    const result = await handler.execute({ level: ["warning"] });
    const after = Date.now();

    expect(result.data).toEqual([]);
    expect(result.prevCursor).toBeGreaterThanOrEqual(before);
    expect(result.prevCursor).toBeLessThanOrEqual(after);
  });

  it("picks up a row stamped before the empty poll but inserted after it", async () => {
    const db = await seed();
    const handler = handlerFor(db);

    const empty = await handler.execute({ direction: "prev", cursor: NEWEST });
    expect(empty.data).toEqual([]);

    // Stamped between the cursor and the moment the empty poll answered —
    // exactly the row a `Date.now()` cursor jumped over.
    const late = new Date(NEWEST.getTime() + 500);
    await db.insert(events).values({ id: 4, level: "info", date: late });

    const next = await handler.execute({
      direction: "prev",
      cursor: empty.prevCursor,
    });

    expect(next.data.map((row) => row.id)).toEqual([4]);
    expect(next.prevCursor).toBe(late.getTime());
  });
});
