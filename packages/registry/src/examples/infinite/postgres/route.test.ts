import type { InfiniteQueryResponse } from "@dtf/registry/lib/data-table";
import { defineFilters } from "@dtf/registry/lib/filters";
import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import SuperJSON from "superjson";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createPgliteDb,
  type PgliteDb,
} from "../../../lib/drizzle/__tests__/pglite";
import { createRows } from "../data";
import { LEVELS, tableSchema, type ColumnSchema } from "../table-schema";
import { logs } from "./logs-table";
import { searchParamsCache } from "./schema";
import { seed } from "./seed";

/**
 * The route end to end against PGlite: a real Postgres, so `ilike`, `&&`,
 * `date_bin` and the cursor are the actual implementations. Counts are checked
 * against the in-memory example's own filter code on the same rows, so the
 * two examples cannot drift apart.
 */

const state = vi.hoisted(() => ({
  db: undefined as unknown,
  fail: false,
}));

vi.mock("./db", () => ({
  getDb: () => {
    if (state.fail) {
      throw new Error("connect ECONNREFUSED postgres://secret@db:5432");
    }
    return state.db;
  },
}));

const NOW = Date.UTC(2025, 0, 15, 12);
const rows = createRows(NOW);
const filters = defineFilters(tableSchema.definition);

type Page = InfiniteQueryResponse<ColumnSchema[]>;

let db: PgliteDb;
let inserted = 0;

beforeAll(async () => {
  db = createPgliteDb();
  state.db = db;
  inserted = await seed(db, rows);
}, 60_000);

afterEach(() => {
  state.fail = false;
});

async function get(params: Record<string, string>): Promise<Response> {
  const { GET } = await import("./api/route");
  const url = new URL("http://localhost/example/postgres/api");
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return GET(new Request(url));
}

async function fetchPage(params: Record<string, string>): Promise<Page> {
  const response = await get(params);
  expect(response.status).toBe(200);
  return SuperJSON.parse<Page>(await response.json());
}

/** What the in-memory example's filters keep for the same query string. */
function expected(params: Record<string, string>): ColumnSchema[] {
  const search = searchParamsCache.parse(params) as Record<string, unknown>;
  return filters.apply(rows, search);
}

describe("seed", () => {
  it("creates a table that matches the Drizzle definition", async () => {
    const result = await db.execute<{ column_name: string }>(
      sql`SELECT column_name FROM information_schema.columns
          WHERE table_name = 'example_logs'`,
    );
    const inDatabase = result.rows.map((row) => row.column_name).sort();
    const inDrizzle = getTableConfig(logs)
      .columns.map((column) => column.name)
      .sort();
    expect(inDatabase).toEqual(inDrizzle);
  });

  it("inserts every row once, and a second run adds none", async () => {
    expect(inserted).toBe(rows.length);
    // The script seeds the generator's fixed ids, so a rerun is a no-op.
    expect(await seed(db, createRows(NOW))).toBe(0);
    const result = await db.execute<{ count: number }>(
      sql`SELECT COUNT(*)::int AS count FROM example_logs`,
    );
    expect(result.rows[0]!.count).toBe(rows.length);
  });
});

describe("GET /example/postgres/api", () => {
  it("serves the newest page first, with counts over every row", async () => {
    const page = await fetchPage({});
    expect(page.meta.totalRowCount).toBe(rows.length);
    expect(page.meta.filterRowCount).toBe(rows.length);
    expect(page.data).toHaveLength(40);
    const newest = [...rows].sort(
      (a, b) => b.date.getTime() - a.date.getTime(),
    );
    expect(page.data[0]!.uuid).toBe(newest[0]!.uuid);
    expect(page.data[0]!.date).toBeInstanceOf(Date);
    expect(page.data[0]!["timing.dns"]).toBe(newest[0]!["timing.dns"]);
  });

  it.each([
    { level: "error" },
    { level: "warning,error", method: "POST" },
    { pathname: "orders" },
    { region: "fra,iad" },
    { latency: "100-800" },
    { status: "500,503", latency: "0-1500" },
  ] as Record<string, string>[])(
    "filters like the in-memory example: %o",
    async (params) => {
      const page = await fetchPage(params);
      expect(page.meta.filterRowCount).toBe(expected(params).length);
      expect(page.meta.totalRowCount).toBe(rows.length);
    },
  );

  it("counts each level the way the in-memory example does", async () => {
    const params = { method: "GET" };
    const page = await fetchPage(params);
    const kept = expected(params);
    const facet = page.meta.facets.level!;
    for (const level of LEVELS) {
      const total = facet.rows.find((row) => row.value === level)?.total ?? 0;
      expect(total).toBe(kept.filter((row) => row.level === level).length);
    }
  });

  it("buckets every filtered row into the chart exactly once", async () => {
    const params = { level: "warning,error" };
    const page = await fetchPage(params);
    const charted = page.meta.chartData.reduce(
      (sum, point) =>
        sum +
        LEVELS.reduce(
          (inner, level) => inner + Number(point[level as keyof typeof point]),
          0,
        ),
      0,
    );
    expect(charted).toBe(page.meta.filterRowCount);
    for (const point of page.meta.chartData) {
      for (const level of LEVELS) expect(point).toHaveProperty(level);
    }
  });

  it("skips the chart for pagination requests", async () => {
    const page = await fetchPage({ _meta: "false" });
    expect(page.meta.chartData).toEqual([]);
  });

  it("pages through the rows without gaps or repeats", async () => {
    const seen = new Set<string>();
    let cursor: number | null = null;
    for (let index = 0; index < 5; index++) {
      const page: Page = await fetchPage({
        size: "100",
        ...(cursor === null ? {} : { cursor: String(cursor), _meta: "false" }),
      });
      for (const row of page.data) {
        expect(seen.has(row.uuid)).toBe(false);
        seen.add(row.uuid);
      }
      cursor = page.nextCursor as number | null;
    }
    expect(seen.size).toBe(500);
  });

  // Live mode polls `direction=prev` from the newest row it has. A poll that
  // finds nothing must keep that cursor, or a row committed late is skipped.
  it("keeps the cursor when a live poll finds no newer rows", async () => {
    const first = await fetchPage({});
    const newest = first.prevCursor as number;
    const poll = await fetchPage({
      cursor: String(newest),
      direction: "prev",
      _meta: "false",
    });
    expect(poll.data).toEqual([]);
    expect(poll.prevCursor).toBe(newest);
  });

  it("answers a failure with a fixed message, never the error", async () => {
    vi.resetModules();
    state.fail = true;
    const response = await get({});
    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("Failed to fetch logs");
    expect(body).not.toContain("secret");
    vi.spyOn(console, "error").mockRestore();
  });
});
