import { defineFilters } from "@dtf/registry/lib/filters";
import { col } from "@dtf/registry/lib/table-schema/col";
import { describe, expect, it } from "vitest";
import type { TinybirdQuery } from "../client";
import { createTinybirdHandler, timelineChart } from "../handler";
import type { TinybirdSortDescriptor, TinybirdSortList } from "../index";
import { sqlConst } from "../sql";

const schema = {
  id: col.string().label("ID").notFilterable(),
  date: col.timestamp().label("Date").filterable("timerange"),
  level: col
    .enum(["success", "error"] as const)
    .label("Level")
    .filterable("checkbox"),
  latency: col
    .number()
    .label("Latency")
    .filterable("slider", { min: 0, max: 9 }),
};
const filters = defineFilters(schema);
const mapping = { id: "id", date: "ts", level: "lvl", latency: "latency" };

/**
 * Records every query and answers by its shape: counts, facets and pages
 * are told apart by what they select.
 */
function fakeQuery(page: Record<string, unknown>[] = []) {
  const seen: string[] = [];
  const query: TinybirdQuery = async ({ sql }) => {
    seen.push(sql);
    if (sql.startsWith("SELECT count() AS __dtf_total")) {
      return [
        {
          __dtf_total: 0,
          __dtf_filtered: 0,
          __dtf_lo: new Date(0),
          __dtf_hi: new Date(0),
        },
      ];
    }
    if (sql.includes("AS __dtf_0")) return page;
    return [];
  };
  return { query, seen };
}

describe("createTinybirdHandler configuration", () => {
  it("refuses a filterable column missing from the mapping", () => {
    expect(() =>
      createTinybirdHandler({
        query: fakeQuery().query,
        datasource: "logs",
        filters,
        columnMapping: { date: "ts", level: "lvl" },
        cursorColumn: "date",
      }),
    ).toThrow(/missing from columnMapping:\n {2}- latency/);
  });

  it("refuses an unknown cursor or tiebreak column", () => {
    const base = {
      query: fakeQuery().query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
    };
    expect(() =>
      createTinybirdHandler({ ...base, cursorColumn: "nope" }),
    ).toThrow('cursorColumn "nope"');
    expect(() =>
      createTinybirdHandler({
        ...base,
        cursorColumn: "date",
        tiebreakColumn: "nope",
      }),
    ).toThrow('tiebreakColumn "nope"');
  });

  it("refuses a datasource or column that is not an identifier", () => {
    const base = { query: fakeQuery().query, filters, cursorColumn: "date" };
    expect(() =>
      createTinybirdHandler({
        ...base,
        datasource: "logs; DROP",
        columnMapping: mapping,
      }),
    ).toThrow("Not a valid ClickHouse identifier");
    expect(() =>
      createTinybirdHandler({
        ...base,
        datasource: "logs",
        columnMapping: { ...mapping, level: "lvl`" },
      }),
    ).toThrow("Not a valid ClickHouse identifier");
  });
});

describe("createTinybirdHandler queries", () => {
  it("projects through positional aliases and maps rows back to schema keys", async () => {
    // A column named like another key's alias: `lvl AS level, level AS x`
    // would let `WHERE level` read the alias. Positional aliases cannot.
    const { query, seen } = fakeQuery([
      {
        __dtf_0: "a",
        __dtf_1: new Date(5),
        __dtf_2: "error",
        __dtf_3: 3,
        __dtf_4: 7,
      },
    ]);
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
      tiebreakColumn: "id",
      select: { region: sqlConst("upper(region)") },
    });
    const result = await handler.execute({ level: ["error"], cursor: 10 });

    expect(result.data).toEqual([
      { id: "a", date: new Date(5), level: "error", latency: 3, region: 7 },
    ]);
    const page = seen.find((sql) => sql.includes("AS __dtf_0"))!;
    expect(page).toContain(
      "SELECT `id` AS __dtf_0, `ts` AS __dtf_1, `lvl` AS __dtf_2, `latency` AS __dtf_3, upper(region) AS __dtf_4 FROM `logs`",
    );
    expect(page).toContain("`lvl` IN (unhex('6572726f72'))");
    expect(page).toContain(
      "`ts` < fromUnixTimestamp64Milli(toInt64(10), 'UTC')",
    );
    expect(page).toMatch(/ORDER BY `ts` DESC, `id` DESC LIMIT 41$/);
  });

  it("orders by the caller's sort between cursor and tiebreak, ascending for prev", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
      tiebreakColumn: "id",
    });
    await handler.execute({
      sort: { id: "latency", desc: true },
      cursor: 10,
      direction: "prev",
      size: 5,
    });
    const page = seen.find((sql) => sql.includes("AS __dtf_0"))!;
    expect(page).toContain("`ts` > fromUnixTimestamp64Milli");
    expect(page).toMatch(
      // The sort flips with the cursor: read backwards, then reversed.
      /ORDER BY `ts` ASC, `latency` ASC, `id` ASC LIMIT 6$/,
    );
  });

  it("orders by every sort of a list, in order, each flipped for prev", async () => {
    const run = async (search: Record<string, unknown>) => {
      const { query, seen } = fakeQuery();
      const handler = createTinybirdHandler({
        query,
        datasource: "logs",
        filters,
        columnMapping: mapping,
        cursorColumn: "date",
        tiebreakColumn: "id",
      });
      await handler.execute({ cursor: 10, size: 5, ...search });
      return seen.find((sql) => sql.includes("AS __dtf_0"))!;
    };
    // typed as the package exports them: both shapes of `search.sort`
    const sort: TinybirdSortList = [
      { id: "latency", desc: true },
      { id: "nope", desc: true },
      { id: "level", desc: false },
    ];
    expect(await run({ sort })).toMatch(
      /ORDER BY `ts` DESC, `latency` DESC, `lvl` ASC, `id` DESC LIMIT 6$/,
    );
    expect(await run({ sort, direction: "prev" })).toMatch(
      /ORDER BY `ts` ASC, `latency` ASC, `lvl` DESC, `id` ASC LIMIT 6$/,
    );
    // A list of one is the single sort.
    const single: TinybirdSortDescriptor = { id: "latency", desc: true };
    expect(await run({ sort: [single] })).toBe(await run({ sort: single }));
  });

  it("ignores a sort on an unmapped key and a size that is not a positive integer", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
      defaultSize: 10,
    });
    await handler.execute({
      sort: { id: "nope; DROP", desc: false },
      size: -1,
    });
    const page = seen.find((sql) => sql.includes("AS __dtf_0"))!;
    expect(page).toMatch(/ORDER BY `ts` DESC LIMIT 11$/);
  });

  it("ignores a sort on an inherited key like constructor", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });
    await handler.execute({ sort: { id: "constructor", desc: false } });
    const page = seen.find((sql) => sql.includes("AS __dtf_0"))!;
    expect(page).toMatch(/ORDER BY `ts` DESC LIMIT 41$/);
  });

  it("caps the page size at maxSize", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
      maxSize: 100,
    });
    await handler.execute({ size: 1_000_000 });
    const page = seen.find((sql) => sql.includes("AS __dtf_0"))!;
    expect(page).toMatch(/LIMIT 101$/);
  });

  it("leaves slider bounds out when a Nullable column holds only NULLs", async () => {
    const handler = createTinybirdHandler({
      query: async ({ sql }) =>
        sql.startsWith("SELECT min(")
          ? [{ __dtf_min: null, __dtf_max: null, __dtf_total: 4 }]
          : [],
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });
    const result = await handler.execute({});
    expect(result.facets.latency).toEqual({
      rows: [],
      total: 4,
      min: undefined,
      max: undefined,
    });
  });

  it("computes slider bounds without the slider filter and facets with all filters", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });
    await handler.execute({ level: ["error"], latency: [1, 2] });
    const slider = seen.find((sql) => sql.startsWith("SELECT min(`latency`)"))!;
    expect(slider).toContain("`lvl` IN");
    expect(slider).not.toContain("BETWEEN");
    const facet = seen.find((sql) =>
      sql.startsWith("SELECT `lvl` AS __dtf_value"),
    )!;
    expect(facet).toContain("`latency` BETWEEN 1 AND 2");
  });

  it("trusts no range and no slider bounds over an empty set", async () => {
    const handler = createTinybirdHandler({
      query: async ({ sql }) =>
        sql.startsWith("SELECT count()")
          ? [
              {
                __dtf_total: 3,
                __dtf_filtered: 0,
                __dtf_lo: new Date(0),
                __dtf_hi: new Date(0),
              },
            ]
          : sql.startsWith("SELECT min(")
            ? [{ __dtf_min: 0, __dtf_max: 0, __dtf_total: 0 }]
            : [],
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });
    const result = await handler.execute({});
    expect(result.totalRowCount).toBe(3);
    expect(result.scope.range).toBeNull();
    expect(result.facets.latency).toEqual({
      rows: [],
      total: 0,
      min: undefined,
      max: undefined,
    });
    expect(result.nextCursor).toBeNull();
    expect(typeof result.prevCursor).toBe("number");
  });
});

describe("createTinybirdHandler prevCursor", () => {
  const handler = () =>
    createTinybirdHandler({
      query: fakeQuery().query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });

  it("keeps the cursor of an empty live poll, so late rows are not skipped", async () => {
    const result = await handler().execute(
      { cursor: new Date(1_000), direction: "prev" },
      { meta: false },
    );
    expect(result.data).toEqual([]);
    expect(result.prevCursor).toBe(1_000);
  });

  it("starts from now when an empty page had no cursor", async () => {
    const before = Date.now();
    const result = await handler().execute({});
    expect(result.prevCursor).toBeGreaterThanOrEqual(before);
  });
});

describe("createTinybirdHandler with meta: false", () => {
  it("runs only the page query and keeps an explicit range", async () => {
    const { query, seen } = fakeQuery();
    const handler = createTinybirdHandler({
      query,
      datasource: "logs",
      filters,
      columnMapping: mapping,
      cursorColumn: "date",
    });
    const from = new Date(1_000);
    const to = new Date(2_000);
    const result = await handler.execute(
      { level: ["error"], date: [from, to] },
      { meta: false },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]).toContain("AS __dtf_0");
    expect(result.facets).toEqual({});
    expect(result.totalRowCount).toBe(0);
    expect(result.filterRowCount).toBe(0);
    expect(result.scope.range).toEqual({ from, to });
  });
});

describe("timelineChart", () => {
  const scopeFor = (rows: Record<string, unknown>[]) => {
    const seen: string[] = [];
    return {
      seen,
      scope: {
        query: (async ({ sql }) => {
          seen.push(sql);
          return rows;
        }) as TinybirdQuery,
        from: sqlConst("`logs`"),
        columns: mapping,
        where: sqlConst("`lvl` = 1"),
        whereWithoutSliders: undefined,
        range: { from: new Date(0), to: new Date(60_000) },
        bucketMs: 5_000,
        cursorColumn: "ts",
      },
    };
  };

  it("pivots rows into buckets with a count for every listed value", async () => {
    const { scope, seen } = scopeFor([
      { __dtf_bucket: 0, __dtf_value: "error", __dtf_total: 2 },
      { __dtf_bucket: 0, __dtf_value: "other", __dtf_total: 1 },
      { __dtf_bucket: 5000, __dtf_value: "success", __dtf_total: 4 },
    ]);
    const chart = await timelineChart(scope, {
      groupBy: "level",
      values: ["success", "error"],
    });
    expect(chart).toEqual([
      { timestamp: 0, success: 0, error: 2, other: 1 },
      { timestamp: 5000, success: 4, error: 0 },
    ]);
    expect(seen[0]).toBe(
      "SELECT toUnixTimestamp(toStartOfInterval(`ts`, toIntervalSecond(5), 'UTC')) * 1000 AS __dtf_bucket, toString(`lvl`) AS __dtf_value, count() AS __dtf_total FROM `logs` WHERE `lvl` = 1 GROUP BY __dtf_bucket, __dtf_value ORDER BY __dtf_bucket ASC",
    );
  });

  it("never lets a group named timestamp overwrite the bucket time", async () => {
    const { scope } = scopeFor([
      { __dtf_bucket: 5000, __dtf_value: "timestamp", __dtf_total: 9 },
    ]);
    expect(await timelineChart(scope, { groupBy: "level" })).toEqual([
      { timestamp: 5000 },
    ]);
  });

  it("counts a group named after an Object.prototype member from 0", async () => {
    const { scope } = scopeFor([
      { __dtf_bucket: 0, __dtf_value: "constructor", __dtf_total: 3 },
      { __dtf_bucket: 0, __dtf_value: "toString", __dtf_total: 2 },
    ]);
    expect(await timelineChart(scope, { groupBy: "level" })).toEqual([
      { timestamp: 0, constructor: 3, toString: 2 },
    ]);
  });

  it("returns nothing without a range and refuses unknown columns", async () => {
    const { scope } = scopeFor([]);
    expect(
      await timelineChart({ ...scope, range: null }, { groupBy: "level" }),
    ).toEqual([]);
    await expect(timelineChart(scope, { groupBy: "nope" })).rejects.toThrow(
      'groupBy "nope"',
    );
    await expect(
      timelineChart(scope, { groupBy: "level", timeColumn: "nope" }),
    ).rejects.toThrow('timeColumn "nope"');
  });
});
