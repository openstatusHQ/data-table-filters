import { readFileSync } from "node:fs";
import { createRows } from "@dtf/registry/examples/infinite/data";
import { toEvent } from "@dtf/registry/examples/infinite/logs/tinybird";
import { defineFilters } from "@dtf/registry/lib/filters";
import {
  conformanceRows,
  conformanceSchema,
  runConformance,
  type ConformanceCase,
} from "@dtf/registry/lib/filters/testing/conformance";
import { col } from "@dtf/registry/lib/table-schema/col";
import SuperJSON from "superjson";
import { beforeAll, describe, expect, it } from "vitest";
import { tinybirdQuery, type TinybirdQuery } from "../client";
import { buildWhere, type TinybirdColumnMapping } from "../filters";
import { createTinybirdHandler, timelineChart } from "../handler";
import { identifier, sqlConst, where } from "../sql";
import {
  deploy,
  hasTinybird,
  localToken,
  replaceRows,
  tinybirdUrl,
  utc,
} from "./tinybird-local";

/**
 * The filter compiler and the handler against a real Tinybird Local: every
 * SQL string here is evaluated by ClickHouse, not by a JavaScript predicate.
 * One file, so the datasources are deployed in one build.
 */

const CONFORMANCE = `SCHEMA >
    \`id\` Int32 \`json:$.id\`,
    \`name\` String \`json:$.name\`,
    \`status\` Int32 \`json:$.status\`,
    \`port\` Int32 \`json:$.port\`,
    \`latency\` Int32 \`json:$.latency\`,
    \`active\` Bool \`json:$.active\`,
    \`level\` LowCardinality(String) \`json:$.level\`,
    \`regions\` Array(String) \`json:$.regions[:]\`,
    \`codes\` Array(Int32) \`json:$.codes[:]\`,
    \`created_at\` DateTime64(3) \`json:$.created_at\`

ENGINE "MergeTree"
ENGINE_SORTING_KEY "id"
`;

const LOGS = `SCHEMA >
    \`uuid\` String \`json:$.uuid\`,
    \`timestamp\` DateTime64(3) \`json:$.timestamp\`,
    \`level\` LowCardinality(String) \`json:$.level\`,
    \`duration_ms\` Int32 \`json:$.duration_ms\`,
    \`regions\` Array(String) \`json:$.regions[:]\`,
    \`message\` String \`json:$.message\`

ENGINE "MergeTree"
ENGINE_SORTING_KEY "timestamp, uuid"
`;

const LEVELS = ["success", "warning", "error"] as const;
const BASE = Date.UTC(2024, 2, 1);

/**
 * 20 log rows a minute apart, newest last, except two tied groups: rows 5–7
 * share one timestamp and rows 12–16 another, so pages of 3 or 4 have to
 * refuse to split a group, and one group is larger than a page.
 */
type LogRow = {
  uuid: string;
  date: Date;
  level: (typeof LEVELS)[number];
  latency: number;
  regions: string[];
  message: string;
};
const logRows: LogRow[] = Array.from({ length: 20 }, (_, i) => {
  const minute = i >= 5 && i <= 7 ? 5 : i >= 12 && i <= 16 ? 12 : i;
  return {
    uuid: `u${String(i).padStart(2, "0")}`,
    date: new Date(BASE + minute * 60_000),
    level: LEVELS[i % 3]!,
    latency: (i * 37) % 500,
    regions: i % 2 === 0 ? ["ams", "fra"] : ["iad"],
    message: i % 4 === 0 ? `GET /api/${i} 50% done` : `POST /items/${i}`,
  };
});

const logsSchema = {
  uuid: col.string().label("ID").notFilterable(),
  date: col.timestamp().label("Date").filterable("timerange"),
  level: col.enum(LEVELS).label("Level").filterable("checkbox"),
  latency: col
    .number()
    .label("Latency")
    .filterable("slider", { min: 0, max: 500 }),
  regions: col
    .array(col.enum(["ams", "fra", "iad"] as const))
    .label("Regions")
    .filterable("checkbox"),
  message: col.string().label("Message").filterable("input"),
};

let query: TinybirdQuery;

/** The example's rows, ending a minute ago so live polls have room. */
const exampleNow = Date.now() - 60_000;
const exampleRows = createRows(exampleNow);

beforeAll(async () => {
  if (!hasTinybird) return;
  const token = await localToken();
  query = tinybirdQuery({ baseUrl: tinybirdUrl!, token });
  await deploy(token, {
    dtf_conformance: CONFORMANCE,
    dtf_logs: LOGS,
    // The example's own datasource, as `tb deploy` would read it.
    logs: readFileSync(
      new URL(
        "../../../examples/infinite/logs/logs.datasource",
        import.meta.url,
      ),
      "utf8",
    ),
  });
  await replaceRows(token, "logs", exampleRows.map(toEvent));
  await replaceRows(
    token,
    "dtf_logs",
    logRows.map((row) => ({
      uuid: row.uuid,
      timestamp: utc(row.date),
      level: row.level,
      duration_ms: row.latency,
      regions: row.regions,
      message: row.message,
    })),
  );
  await replaceRows(
    token,
    "dtf_conformance",
    conformanceRows.map((row) => ({
      id: row.id,
      name: row.name,
      status: row.status,
      port: row.port,
      latency: row.latency,
      active: row.active,
      level: row.level,
      regions: row.regions,
      codes: row.codes,
      created_at: utc(row.createdAt),
    })),
  );
}, 120_000);

describe.skipIf(!hasTinybird)("filters on Tinybird", () => {
  const filters = defineFilters(conformanceSchema);
  const mapping: TinybirdColumnMapping = {
    name: "name",
    status: "status",
    port: "port",
    latency: "latency",
    active: "active",
    level: "level",
    regions: "regions",
    codes: "codes",
    createdAt: "created_at",
  };

  async function select(testCase: ConformanceCase): Promise<number[]> {
    const condition = buildWhere(
      filters,
      { [testCase.key]: testCase.value },
      mapping,
    );
    const rows = await query(
      sqlConst(
        `SELECT ${identifier("id").sql} AS id FROM ${identifier("dtf_conformance").sql}${where(condition).sql}`,
      ),
    );
    return rows.map((row) => Number(row.id));
  }

  // ClickHouse answers every case the way the corpus does, the local-time
  // day boundaries included: they are instants by the time they reach SQL.
  runConformance({ engine: "tinybird", select, supports: () => true });
});

describe.skipIf(!hasTinybird)("createTinybirdHandler on Tinybird", () => {
  const filters = defineFilters(logsSchema);
  const handler = () =>
    createTinybirdHandler({
      query,
      datasource: "dtf_logs",
      filters,
      columnMapping: {
        uuid: "uuid",
        date: "timestamp",
        level: "level",
        latency: "duration_ms",
        regions: "regions",
        message: "message",
      },
      cursorColumn: "date",
      tiebreakColumn: "uuid",
    });

  /** The handler's order: date descending, then uuid descending. */
  const newestFirst = [...logRows].sort(
    (a, b) =>
      b.date.getTime() - a.date.getTime() || b.uuid.localeCompare(a.uuid),
  );
  const after = (row: LogRow) => row.date.getTime() + 1;

  it("returns rows keyed by schema key, decoded", async () => {
    const result = await handler().execute({
      size: 1,
      cursor: after(newestFirst[0]!),
    });
    expect(result.data).toEqual([
      {
        uuid: "u19",
        date: newestFirst[0]!.date,
        level: newestFirst[0]!.level,
        latency: newestFirst[0]!.latency,
        regions: newestFirst[0]!.regions,
        message: newestFirst[0]!.message,
      },
    ]);
  });

  it("pages through every row exactly once without splitting a tie", async () => {
    const seen: string[] = [];
    const pages: Record<string, unknown>[][] = [];
    let cursor: number | null = after(newestFirst[0]!);
    for (let i = 0; i < 20 && cursor !== null; i++) {
      const result = await handler().execute({ size: 4, cursor });
      if (result.data.length === 0) break;
      pages.push(result.data);
      seen.push(...result.data.map((row) => row.uuid as string));
      cursor = result.nextCursor;
    }
    expect(seen).toEqual(newestFirst.map((row) => row.uuid));
    for (let i = 1; i < pages.length; i++) {
      const last = pages[i - 1]!.at(-1)!.date as Date;
      const first = pages[i]![0]!.date as Date;
      expect(first.getTime()).toBeLessThan(last.getTime());
    }
  });

  it("returns a whole tied group when it is larger than the page", async () => {
    const group = logRows.filter(
      (row) => row.uuid >= "u12" && row.uuid <= "u16",
    );
    const result = await handler().execute({
      size: 3,
      cursor: after(group[0]!),
    });
    expect(result.data.map((row) => row.uuid)).toEqual([
      "u16",
      "u15",
      "u14",
      "u13",
      "u12",
    ]);
    expect(result.nextCursor).toBe(group[0]!.date.getTime());
  });

  it("fetches newer rows with direction prev, newest first", async () => {
    const row9 = logRows[9]!;
    const result = await handler().execute({
      size: 3,
      cursor: row9.date.getTime(),
      direction: "prev",
    });
    // Rows 10, 11 and the group 12–16 are newer; 12–16 cannot be split.
    expect(result.data.map((row) => row.uuid)).toEqual(["u11", "u10"]);
    expect(result.prevCursor).toBe(logRows[11]!.date.getTime());
  });

  it("counts and facets the filtered set, sliders over the set without sliders", async () => {
    const search = { level: ["error"], latency: [0, 200] };
    const result = await handler().execute(search);

    const byLevel = logRows.filter((row) => row.level === "error");
    const all = byLevel.filter((row) => row.latency <= 200);
    expect(result.totalRowCount).toBe(20);
    expect(result.filterRowCount).toBe(all.length);

    // Slider bounds ignore the slider itself.
    const latencies = byLevel.map((row) => row.latency);
    expect(result.facets.latency).toEqual({
      rows: [],
      total: byLevel.length,
      min: Math.min(...latencies),
      max: Math.max(...latencies),
    });

    // Checkbox facets see every filter, including the one on themselves.
    expect(result.facets.level).toEqual({
      rows: [{ value: "error", total: all.length }],
      total: all.length,
      min: undefined,
      max: undefined,
    });

    // Array facets count members.
    const regionCounts = new Map<string, number>();
    for (const row of all) {
      for (const region of row.regions) {
        regionCounts.set(region, (regionCounts.get(region) ?? 0) + 1);
      }
    }
    expect(
      Object.fromEntries(
        result.facets.regions!.rows.map((r) => [r.value, r.total]),
      ),
    ).toEqual(Object.fromEntries(regionCounts));
  });

  it("matches a substring with % in it literally", async () => {
    const result = await handler().execute({ message: "50% DONE" });
    expect(result.filterRowCount).toBe(
      logRows.filter((row) => row.message.includes("50% done")).length,
    );
  });

  it("resolves the range from the date filter, else from the set", async () => {
    const from = new Date(BASE + 2 * 60_000);
    const to = new Date(BASE + 9 * 60_000);
    const explicit = await handler().execute({ date: [from, to] });
    expect(explicit.scope.range).toEqual({ from, to });

    const discovered = await handler().execute({ level: ["warning"] });
    const dates = logRows
      .filter((row) => row.level === "warning")
      .map((row) => row.date.getTime());
    expect(discovered.scope.range).toEqual({
      from: new Date(Math.min(...dates)),
      to: new Date(Math.max(...dates)),
    });
  });

  it("answers an empty set with no range and no slider bounds", async () => {
    const result = await handler().execute({ message: "no such message" });
    expect(result.filterRowCount).toBe(0);
    expect(result.data).toEqual([]);
    expect(result.scope.range).toBeNull();
    expect(result.facets.latency).toEqual({
      rows: [],
      total: 0,
      min: undefined,
      max: undefined,
    });
  });

  it("buckets the timeline over the filtered set", async () => {
    const result = await handler().execute({ regions: ["iad"] });
    const chart = await timelineChart(result.scope, {
      groupBy: "level",
      values: LEVELS,
    });
    expect(chart.length).toBeGreaterThan(0);
    let sum = 0;
    for (const bucket of chart) {
      expect(bucket.timestamp % result.scope.bucketMs).toBe(0);
      for (const level of LEVELS) {
        expect(typeof bucket[level]).toBe("number");
        sum += bucket[level]!;
      }
    }
    expect(sum).toBe(result.filterRowCount);
  });
});

describe.skipIf(!hasTinybird)("the log viewer example route", () => {
  type Body = {
    data: { uuid: string; date: Date }[];
    meta: {
      totalRowCount: number;
      filterRowCount: number;
      chartData: { timestamp: number }[];
      facets: Record<string, { rows: { value: unknown; total: number }[] }>;
    };
    nextCursor: number | null;
    prevCursor: number | null;
  };
  async function get(params: string): Promise<Body> {
    const { GET } = await import(
      "@dtf/registry/examples/infinite/logs/api/route"
    );
    const response = await GET(
      new Request(`http://localhost/example/logs/api?${params}`),
    );
    expect(response.status).toBe(200);
    return SuperJSON.parse<Body>((await response.json()) as string);
  }

  it("serves the first page with meta, facets and chart", async () => {
    const body = await get("size=10");
    expect(body.data.map((row) => row.uuid)).toEqual(
      exampleRows.slice(0, 10).map((row) => row.uuid),
    );
    expect(body.data[0]!.date).toEqual(exampleRows[0]!.date);
    expect(body.meta.totalRowCount).toBe(exampleRows.length);
    expect(body.meta.filterRowCount).toBe(exampleRows.length);
    expect(body.meta.chartData.length).toBeGreaterThan(0);
    const levels = body.meta.facets.level!.rows;
    expect(levels.reduce((sum, r) => sum + r.total, 0)).toBe(
      exampleRows.length,
    );
  });

  it("filters, and skips meta on pagination", async () => {
    const errors = exampleRows.filter((row) => row.level === "error");
    const first = await get("level=error&size=5");
    expect(first.meta.filterRowCount).toBe(errors.length);
    const next = await get(
      `level=error&size=5&cursor=${first.nextCursor}&_meta=false`,
    );
    expect(next.data.map((row) => row.uuid)).toEqual(
      errors.slice(5, 10).map((row) => row.uuid),
    );
    expect(next.meta.facets).toEqual({});
    expect(next.meta.chartData).toEqual([]);
  });

  it("answers a live poll with nothing newer, then nothing missing", async () => {
    const poll = await get(
      `direction=prev&cursor=${exampleRows[0]!.date.getTime()}&_meta=false`,
    );
    expect(poll.data).toEqual([]);
    // The next poll asks from the same place: a row still being ingested
    // with a timestamp before "now" is picked up once it lands.
    expect(poll.prevCursor).toBe(exampleRows[0]!.date.getTime());
    const behind = await get(
      `direction=prev&size=3&cursor=${exampleRows[5]!.date.getTime()}&_meta=false`,
    );
    expect(behind.data.map((row) => row.uuid)).toEqual(
      exampleRows.slice(2, 5).map((row) => row.uuid),
    );
  });
});
