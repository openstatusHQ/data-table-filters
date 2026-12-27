import { defineFilters } from "@dtf/registry/lib/filters";
import { sql, type SQL } from "drizzle-orm";
import { integer, PgDialect, pgTable, timestamp } from "drizzle-orm/pg-core";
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

  const mapping = { id: items.id, date: items.createdAt };
  const toSql = (order: SQL | undefined) =>
    order ? new PgDialect().sqlToQuery(order).sql : undefined;

  it("buildOrderBy orders by every sort of a list, in order", () => {
    expect(
      toSql(
        buildOrderBy(mapping, [
          { id: "date", desc: true },
          { id: "id", desc: false },
        ]),
      ),
    ).toBe('"guard_items"."created_at" desc, "guard_items"."id" asc');
  });

  it("buildOrderBy writes a list of one exactly as the single sort", () => {
    const single = toSql(buildOrderBy(mapping, { id: "id", desc: true }));
    expect(single).toBe('"guard_items"."id" desc');
    expect(toSql(buildOrderBy(mapping, [{ id: "id", desc: true }]))).toBe(
      single,
    );
  });

  it("buildOrderBy flips every sort for a prev page", () => {
    const sort = [
      { id: "date", desc: true },
      { id: "id", desc: false },
    ];
    expect(toSql(buildOrderBy(mapping, sort, "prev"))).toBe(
      '"guard_items"."created_at" asc, "guard_items"."id" desc',
    );
    expect(toSql(buildOrderBy(mapping, sort, "next"))).toBe(
      toSql(buildOrderBy(mapping, sort)),
    );
  });

  it("buildOrderBy skips an unmapped sort of a list on its own", () => {
    expect(
      toSql(
        buildOrderBy(mapping, [
          { id: "constructor", desc: true },
          { id: "id", desc: false },
        ]),
      ),
    ).toBe('"guard_items"."id" asc');
    expect(buildOrderBy(mapping, [])).toBeUndefined();
    expect(buildOrderBy(mapping, [{ id: "nope", desc: true }])).toBeUndefined();
  });

  it("the handler orders by a list between cursor and tiebreak", async () => {
    // Three rows on one timestamp, older than every seeded row: only the sort
    // list can order them, and the tiebreak alone (id desc) would say
    // 103, 102, 101.
    const tied = new Date(Date.UTC(2020, 0, 1));
    await db
      .insert(items)
      .values([101, 102, 103].map((id) => ({ id, createdAt: tied })));
    const result = await handler().execute({
      sort: [
        { id: "id", desc: false },
        { id: "date", desc: true },
      ],
      cursor: new Date(tied.getTime() + 1),
    });
    expect(result.data.map((row) => row.id)).toEqual([101, 102, 103]);
  });
});
