import { defineFilters } from "@dtf/registry/lib/filters";
import { sql } from "drizzle-orm";
import { integer, pgTable, timestamp } from "drizzle-orm/pg-core";
import { beforeAll, describe, expect, it } from "vitest";
import { createDrizzleHandler } from "../handler";
import { buildOrderBy } from "../sorting";
import { createPgliteDb, type PgliteDb } from "./pglite";

/**
 * `size` and `sort` come straight from the URL. A crafted value must fall
 * back to a sane page, never reach Postgres as a broken LIMIT or an
 * ORDER BY on something that is not a column.
 */
const items = pgTable("guard_items", {
  id: integer("id").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull(),
});

const ROWS = 60;
let db: PgliteDb;

function handler(options: { defaultSize?: number; maxSize?: number } = {}) {
  return createDrizzleHandler({
    db,
    table: items,
    filters: defineFilters([
      { key: "date", type: "timerange", kind: "timestamp" },
    ]),
    columnMapping: { id: items.id, date: items.createdAt },
    cursorColumn: "date",
    ...options,
  });
}

beforeAll(async () => {
  db = createPgliteDb();
  await db.execute(
    sql`CREATE TABLE guard_items (id integer PRIMARY KEY, created_at timestamptz NOT NULL)`,
  );
  const start = Date.UTC(2025, 0, 1);
  await db.insert(items).values(
    Array.from({ length: ROWS }, (_, i) => ({
      id: i + 1,
      createdAt: new Date(start + i * 60_000),
    })),
  );
});

describe("createDrizzleHandler size", () => {
  it.each([0, -5, 2.5, Number.NaN])(
    "falls back to defaultSize for size=%s",
    async (size) => {
      const result = await handler({ defaultSize: 7 }).execute({ size });
      expect(result.data).toHaveLength(7);
    },
  );

  it("caps size at maxSize", async () => {
    const result = await handler({ maxSize: 10 }).execute({ size: 1_000_000 });
    expect(result.data).toHaveLength(10);
    expect(result.nextCursor).not.toBeNull();
  });

  it("keeps a valid size", async () => {
    const result = await handler().execute({ size: 12 });
    expect(result.data).toHaveLength(12);
  });
});

describe("createDrizzleHandler sort", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])(
    "ignores the inherited key %s instead of failing",
    async (id) => {
      const result = await handler().execute({ sort: { id, desc: true } });
      expect(result.data.length).toBeGreaterThan(0);
    },
  );

  it("buildOrderBy returns undefined for inherited keys", () => {
    const mapping = { id: items.id };
    expect(buildOrderBy(mapping, { id: "constructor", desc: false })).toBe(
      undefined,
    );
    expect(buildOrderBy(mapping, { id: "id", desc: false })).toBeDefined();
  });
});
