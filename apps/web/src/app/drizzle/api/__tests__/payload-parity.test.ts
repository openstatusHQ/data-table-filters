import { columnMapping } from "@/app/drizzle/column-mapping";
import type {
  InfiniteQueryResponse,
  LogsMeta,
} from "@/app/drizzle/query-options";
import type { ColumnSchema } from "@/app/drizzle/schema";
import { NextRequest } from "next/server";
import SuperJSON from "superjson";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The REST route and the MCP route must serialize the same row the same way.
 *
 * Both used to hand-write the inverse of `columnMapping`, and the two copies
 * had already drifted: the MCP one silently dropped `headers`. The MCP route
 * now builds its tool from the table's manifest and reads every row through
 * the REST route in-process, so there is one projection. This suite keeps it
 * that way.
 *
 * ## What this covers, and what it does not
 *
 * Both real route modules are invoked end to end: `GET` from `route.ts` with a
 * `NextRequest`, and the MCP `POST` with a JSON-RPC `tools/call`. Only
 * `createDrizzleHandler` is mocked, so everything downstream of the projection
 * — search-param parsing, the percentile pass, SuperJSON encoding, the
 * manifest, MCP tool dispatch and JSON encoding — is the production code path.
 *
 * What it does NOT cover is the projection itself: the fixture stands in for
 * what the handler returns, so a bug inside `createDrizzleHandler` would not
 * show up here. That is covered against real Postgres, ungated, in
 * `packages/registry/src/lib/drizzle/__tests__/handler-projection.test.ts`.
 * The fixture is instead pinned to `columnMapping` by the first test below, so
 * it cannot quietly drift into testing a narrower row than the routes receive.
 */

/** Fields the routes project outside `columnMapping`, via `select:`. */
const SELECT_EXTRAS = ["headers", "message"] as const;

const mocked = vi.hoisted(() => {
  /**
   * Rows exactly as `createDrizzleHandler` hands them over: keyed by schema
   * keys, `date` still a `Date`, `percentile` not yet computed.
   */
  const data: Record<string, unknown>[] = [
    {
      uuid: "0f7c4c3e-1a2b-4c5d-8e9f-000000000001",
      level: "success",
      method: "GET",
      host: "api.example.com",
      pathname: "/users",
      status: 200,
      latency: 50,
      regions: ["us-east-1", "eu-west-1"],
      date: new Date("2025-01-15T11:00:00.000Z"),
      headers: { "content-type": "application/json" },
      message: "OK",
      "timing.dns": 5,
      "timing.connection": 10,
      "timing.tls": 8,
      "timing.ttfb": 20,
      "timing.transfer": 7,
    },
    {
      uuid: "0f7c4c3e-1a2b-4c5d-8e9f-000000000002",
      level: "error",
      method: "POST",
      host: "cdn.example.com",
      pathname: "/assets",
      status: 500,
      latency: 900,
      regions: ["ap-south-1"],
      date: new Date("2025-01-15T10:00:00.000Z"),
      headers: { "content-type": "text/html", "x-trace": "abc" },
      // Nullable in the database, and left null: the deleted remaps rewrote
      // this to `undefined`, which JSON drops entirely. Pinning null here is
      // what makes the two payloads comparable at all.
      message: null,
      "timing.dns": 25,
      "timing.connection": 30,
      "timing.tls": 40,
      "timing.ttfb": 700,
      "timing.transfer": 105,
    },
  ];

  const result = {
    data,
    facets: {
      level: {
        rows: [
          { value: "success", total: 1 },
          { value: "error", total: 1 },
        ],
        total: 2,
      },
    },
    totalRowCount: 8,
    filterRowCount: 2,
    nextCursor: new Date("2025-01-15T10:00:00.000Z").getTime(),
    prevCursor: new Date("2025-01-15T11:00:00.000Z").getTime(),
    scope: {
      db: null,
      table: null,
      columns: {},
      where: undefined,
      whereWithoutSliders: undefined,
      // A null range short-circuits the chart query, so no database is touched.
      range: null,
      bucketMs: 1_000,
    },
  };

  // A fresh deep copy per call. The REST route mutates its rows to attach
  // `percentile`; sharing one array between the two routes would let that
  // mutation leak into the MCP payload and fake a parity that is not there.
  const execute = vi.fn(async () => structuredClone(result));

  return { data, result, execute };
});

vi.mock("@dtf/registry/lib/drizzle", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@dtf/registry/lib/drizzle")>();
  return {
    ...actual,
    createDrizzleHandler: () => ({
      sliderKeys: [],
      facetKeys: [],
      dateKeys: [],
      execute: mocked.execute,
    }),
  };
});

const { GET } = await import("../route");
const { POST } = await import("../mcp/route");

type RestPayload = InfiniteQueryResponse<ColumnSchema[], LogsMeta>;

async function fetchRest(): Promise<{ status: number; body: RestPayload }> {
  const response = await GET(
    new NextRequest("http://localhost/drizzle/api?size=40"),
  );
  const raw = (await response.json()) as string;
  return { status: response.status, body: SuperJSON.parse<RestPayload>(raw) };
}

async function mcp(method: string, params: Record<string, unknown> = {}) {
  const response = await POST(
    new Request("http://localhost/drizzle/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
  );
  // A JSON-RPC result is whatever the method returns; each caller casts it.
  return ((await response.json()) as { result: unknown }).result;
}

async function fetchMcp(): Promise<{
  rows: Record<string, unknown>[];
  total: number;
}> {
  const result = (await mcp("tools/call", {
    name: "query_table",
    arguments: {},
  })) as { isError?: boolean; content: { text: string }[] };
  expect(result.isError).toBeFalsy();
  return JSON.parse(result.content[0].text);
}

beforeEach(() => {
  mocked.execute.mockClear();
  // The parity suites describe the payload with demo actions OFF. Whatever
  // the ambient shell has set, tests decide per case.
  delete process.env.ALLOW_DEMO_ACTIONS;
});

describe("the fixture matches what the routes actually receive", () => {
  it("carries every key the handler projects, and no others", () => {
    // Both routes build their handler with `columnMapping` plus two extras,
    // so the projected row shape is exactly this union. If a column is added to
    // the mapping, this fails until the fixture grows with it.
    const projected = [...Object.keys(columnMapping), ...SELECT_EXTRAS].sort();

    for (const row of mocked.data) {
      expect(Object.keys(row).sort()).toEqual(projected);
    }
  });

  it("includes the keys the drifted MCP copy used to drop", () => {
    for (const row of mocked.data) {
      expect(Object.keys(row)).toContain("headers");
      expect(Object.keys(row)).toContain("message");
    }
  });
});

describe("REST and MCP payload parity", () => {
  it("both routes serve rows from the same handler", async () => {
    await fetchRest();
    await fetchMcp();
    // Guards against a broken mock making everything below vacuous.
    expect(mocked.execute).toHaveBeenCalledTimes(2);
  });

  it("returns the same rows, in the same order, keyed identically", async () => {
    const { status, body } = await fetchRest();
    const mcp = await fetchMcp();

    expect(status).toBe(200);
    expect(body.data).toHaveLength(mocked.data.length);
    expect(mcp.rows).toHaveLength(mocked.data.length);

    for (const [index, mcpRow] of mcp.rows.entries()) {
      const restRow = body.data[index] as unknown as Record<string, unknown>;

      expect(Object.keys(mcpRow).sort()).toEqual(Object.keys(restRow).sort());

      for (const key of Object.keys(mcpRow)) {
        if (key === "date") continue;
        expect(mcpRow[key]).toEqual(restRow[key]);
      }
    }
  });

  it("differs on `date` only — a Date over REST, an ISO string over MCP", async () => {
    const { body } = await fetchRest();
    const mcp = await fetchMcp();

    for (const [index, mcpRow] of mcp.rows.entries()) {
      const restRow = body.data[index];

      expect(restRow.date).toBeInstanceOf(Date);
      expect(typeof mcpRow.date).toBe("string");
      // The deliberate difference is the encoding, never the instant.
      expect(new Date(mcpRow.date as string).getTime()).toBe(
        restRow.date.getTime(),
      );
      const source = mocked.data[index].date as Date;
      expect(mcpRow.date).toBe(source.toISOString());
      expect(restRow.date.getTime()).toBe(source.getTime());
    }
  });

  it("carries `headers` on both — the field the MCP copy had silently dropped", async () => {
    const { body } = await fetchRest();
    const mcp = await fetchMcp();

    for (const [index, mcpRow] of mcp.rows.entries()) {
      const expected = mocked.data[index].headers;
      expect(mcpRow.headers).toEqual(expected);
      expect(body.data[index].headers).toEqual(expected);
      // Non-trivially populated, so an empty object cannot pass this.
      expect(Object.keys(mcpRow.headers as object).length).toBeGreaterThan(0);
    }
  });

  it("carries every dotted timing key on both", async () => {
    const { body } = await fetchRest();
    const mcp = await fetchMcp();

    const timingKeys = Object.keys(columnMapping).filter((key) =>
      key.startsWith("timing."),
    );
    expect(timingKeys).toHaveLength(5);

    for (const [index, mcpRow] of mcp.rows.entries()) {
      const restRow = body.data[index] as unknown as Record<string, unknown>;
      for (const key of timingKeys) {
        expect(mcpRow[key]).toBe(mocked.data[index][key]);
        expect(restRow[key]).toBe(mocked.data[index][key]);
      }
    }
  });

  it("preserves a null `message` identically on both", async () => {
    const { body } = await fetchRest();
    const mcp = await fetchMcp();

    const index = mocked.data.findIndex((row) => row.message === null);
    expect(index).toBeGreaterThanOrEqual(0);
    // Documented, not endorsed: the deleted remaps wrote `?? undefined`, which
    // JSON omits. Both routes now emit the column's value, so they agree.
    expect(mcp.rows[index].message).toBeNull();
    expect(body.data[index].message).toBeNull();
  });

  it("reports the same filtered total", async () => {
    const { body } = await fetchRest();
    const mcp = await fetchMcp();

    expect(mcp.total).toBe(body.meta.filterRowCount);
    expect(mcp.total).toBe(mocked.result.filterRowCount);
  });
});

describe("percentile reaches MCP too", () => {
  // The MCP route used to run its own projection without the REST route's
  // percentile pass. Reading through the REST route, it gets the same field.
  it("carries the REST route's percentile on every MCP row", async () => {
    const { body } = await fetchRest();
    const mcpPayload = await fetchMcp();

    for (const [index, row] of mcpPayload.rows.entries()) {
      expect(typeof row.percentile).toBe("number");
      expect(row.percentile).toBe(body.data[index].percentile);
    }
  });
});

describe("the table in the chat", () => {
  it("lists query_table and the view's own tools", async () => {
    const { tools } = (await mcp("tools/list")) as {
      tools: { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    };
    const names = tools.map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(["query_table", "table_page", "table_manifest"]),
    );
    const query = tools.find((tool) => tool.name === "query_table");
    expect(query?._meta?.ui?.resourceUri).toBe("ui://data-table/table.html");
  });

  it("serves the view as a resource", async () => {
    const { contents } = (await mcp("resources/read", {
      uri: "ui://data-table/table.html",
    })) as { contents: { text: string }[] };
    expect(contents[0].text).toContain("<html");
  });

  it("does not offer row actions, even when the demo enables them", async () => {
    // The handler caches the manifest, so load a fresh route module with
    // actions on before its first request.
    process.env.ALLOW_DEMO_ACTIONS = "1";
    try {
      vi.resetModules();
      const fresh = await import("../mcp/route");
      const response = await fresh.POST(
        new Request("http://localhost/drizzle/api/mcp", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "tools/list",
            params: {},
          }),
        }),
      );
      const { result } = (await response.json()) as {
        result: { tools: { name: string }[] };
      };
      expect(result.tools.map((tool) => tool.name).sort()).toEqual(
        ["query_table", "table_manifest", "table_page"].sort(),
      );
    } finally {
      delete process.env.ALLOW_DEMO_ACTIONS;
    }
  });

  it("sends the agent rows without `_actions`, even when the demo enables them", async () => {
    process.env.ALLOW_DEMO_ACTIONS = "1";
    try {
      const mcpPayload = await fetchMcp();
      expect(mcpPayload.rows.length).toBeGreaterThan(0);
      for (const row of mcpPayload.rows) {
        expect(Object.keys(row)).not.toContain("_actions");
      }
    } finally {
      delete process.env.ALLOW_DEMO_ACTIONS;
    }
  });
});

describe("the chart query", () => {
  /** A result whose scope has a range, so the chart query would run. */
  function withChartScope(chartQuery: ReturnType<typeof vi.fn>) {
    mocked.execute.mockImplementationOnce(async () => {
      const result = structuredClone(mocked.result);
      return {
        ...result,
        scope: {
          ...result.scope,
          db: { execute: chartQuery },
          range: {
            from: new Date("2025-01-15T10:00:00.000Z"),
            to: new Date("2025-01-15T11:00:00.000Z"),
          },
        },
      } as unknown as typeof mocked.result;
    });
  }

  it("runs for the page", async () => {
    const chartQuery = vi.fn(async () => ({ rows: [] }));
    withChartScope(chartQuery);
    await fetchRest();
    expect(chartQuery).toHaveBeenCalledTimes(1);
  });

  // Neither the agent nor the in-chat table reads `chartData`, so the MCP
  // route must not pay for the GROUP BY.
  it("does not run for the MCP route", async () => {
    const chartQuery = vi.fn(async () => ({ rows: [] }));
    withChartScope(chartQuery);
    await fetchMcp();
    expect(chartQuery).not.toHaveBeenCalled();
  });
});

describe("row actions on the REST payload", () => {
  /**
   * The demo's actions are gated by `ALLOW_DEMO_ACTIONS`. Off, the payload is
   * exactly what it was before actions existed — that is what keeps the parity
   * suite above honest. On, every row is stamped with `_actions` and `meta`
   * advertises the descriptors, with nothing but the public keys.
   */
  afterEach(() => {
    delete process.env.ALLOW_DEMO_ACTIONS;
  });

  it("emits neither `meta.actions` nor `_actions` when demo actions are off", async () => {
    delete process.env.ALLOW_DEMO_ACTIONS;
    const { body } = await fetchRest();
    expect(body.meta).not.toHaveProperty("actions");
    for (const row of body.data) {
      expect(Object.keys(row)).not.toContain("_actions");
    }
  });

  it("stamps each row with the actions its `when` guard allows, and publishes the descriptors", async () => {
    process.env.ALLOW_DEMO_ACTIONS = "1";
    const { body } = await fetchRest();

    expect(body.meta.actions?.map((action) => action.id)).toEqual([
      "acknowledge",
      "delete",
    ]);
    for (const action of body.meta.actions ?? []) {
      expect(Object.keys(action).sort()).toEqual(
        expect.arrayContaining(["id", "label", "scope", "href"]),
      );
      expect(action).not.toHaveProperty("handler");
      expect(action).not.toHaveProperty("when");
      expect(action.href).toBe(`/drizzle/api/actions/${action.id}`);
    }

    const byLevel = Object.fromEntries(
      body.data.map((row) => [
        row.level,
        (row as unknown as { _actions: string[] })._actions,
      ]),
    );
    // `acknowledge` is guarded by `when: { level: ["error"] }`.
    expect(byLevel).toEqual({
      success: ["delete"],
      error: ["acknowledge", "delete"],
    });
  });
});
