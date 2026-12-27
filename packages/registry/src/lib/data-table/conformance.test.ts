import {
  col,
  createTableManifest,
  createTableSchema,
  type SchemaJSON,
  type TableCapabilities,
  type TableManifest,
} from "@dtf/registry/lib/table-schema";
import { describe, expect, it } from "vitest";
import {
  formatConformanceReport,
  runEndpointConformance,
  type ConformanceReport,
} from "./conformance";

const tableSchema = createTableSchema({
  uuid: col.string().label("ID"),
  level: col.enum(["error", "info"]).label("Level").filterable("checkbox"),
  host: col.string().label("Host"),
});

function manifest(capabilities?: Partial<TableCapabilities>): TableManifest {
  return createTableManifest({
    schema: tableSchema,
    primaryKey: "uuid",
    capabilities,
  });
}

type Row = Record<string, unknown>;

/**
 * A compliant fake endpoint. Each test breaks exactly one thing about it, so a
 * failing check is attributable to that one deviation.
 */
function endpoint(config?: {
  rows?: (params: URLSearchParams) => Row[];
  facets?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  nextCursor?: unknown;
  prevCursor?: unknown;
  status?: (params: URLSearchParams) => number | null;
  body?: (params: URLSearchParams) => unknown;
}) {
  const calls: string[] = [];

  const fetchImpl = async (url: string): Promise<Response> => {
    calls.push(url);
    const params = new URLSearchParams(url.split("?")[1] ?? "");

    const status = config?.status?.(params);
    if (status) {
      return new Response("nope", { status, statusText: "Boom" });
    }

    if (config?.body) {
      return Response.json(config.body(params));
    }

    const size = Number(params.get("size") ?? 5);
    const cursor = Number(params.get("cursor") ?? 100);
    const rows =
      config?.rows?.(params) ??
      Array.from({ length: size }, (_, i) => ({
        uuid: `id-${cursor}-${i}`,
        level: "info",
        host: "a.com",
      }));

    return Response.json({
      data: rows,
      meta: {
        totalRowCount: 100,
        filterRowCount: 100,
        chartData: [],
        facets: config?.facets ?? {
          level: { rows: [{ value: "info", total: 100 }], total: 100 },
        },
        ...config?.meta,
      },
      nextCursor:
        config?.nextCursor !== undefined ? config.nextCursor : cursor - 10,
      prevCursor:
        config?.prevCursor !== undefined ? config.prevCursor : cursor + 10,
    });
  };

  return { fetch: fetchImpl as unknown as typeof fetch, calls };
}

function check(report: ConformanceReport, id: string) {
  const found = report.checks.find((c) => c.id === id);
  if (!found) throw new Error(`no check with id ${id}`);
  return found;
}

describe("runEndpointConformance", () => {
  it("passes a compliant endpoint", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ facets: true, totalRowCount: true }),
      fetch: endpoint().fetch,
    });

    expect(
      report.checks.filter((c) => c.status === "fail"),
      formatConformanceReport(report),
    ).toEqual([]);
    expect(report.ok).toBe(true);
    expect(check(report, "responds").status).toBe("pass");
    expect(check(report, "response-shape").status).toBe("pass");
  });

  it("reports an unreachable endpoint without running the rest", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: (async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });

    expect(report.ok).toBe(false);
    expect(check(report, "responds").detail).toContain("ECONNREFUSED");
    expect(report.checks).toHaveLength(1);
  });

  it("reports a non-2xx", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ status: () => 500 }).fetch,
    });

    expect(check(report, "responds").status).toBe("fail");
    expect(check(report, "responds").detail).toContain("500");
  });

  it("reports a response that does not match the contract", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ body: () => ({ rows: [], total: 0 }) }).fetch,
    });

    expect(check(report, "response-shape").status).toBe("fail");
    expect(check(report, "response-shape").issues?.length).toBeGreaterThan(0);
  });

  it("catches an endpoint that ignores `size`", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      size: 5,
      fetch: endpoint({
        rows: () => Array.from({ length: 50 }, (_, i) => ({ uuid: `id-${i}` })),
      }).fetch,
    });

    expect(check(report, "size").status).toBe("fail");
    expect(check(report, "size").detail).toContain("50");
  });

  describe("a page larger than `size`", () => {
    // What `createDrizzleHandler` does when one cursor value spans the whole
    // page: the next page is read with a strict `<`, so cutting the group at
    // `size` would drop the rest of it, and it returns the group whole.
    const TIED = Date.parse("2026-11-06T12:30:24.312Z");
    const timed = createTableManifest({
      schema: createTableSchema({
        uuid: col.string().label("ID"),
        date: col.timestamp().label("Date"),
        quantity: col.number().label("Quantity"),
      }),
      primaryKey: "uuid",
    });
    const tiedGroup = (date: unknown) =>
      Array.from({ length: 6 }, (_, i) => ({
        uuid: `id-${i}`,
        date,
        quantity: i,
      }));

    it("passes when it is one group of rows sharing the cursor value", async () => {
      // Regression: the kit failed this repo's own Drizzle endpoint — six log
      // rows are written per timestamp, and the default probe asks for five.
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: timed,
        size: 5,
        fetch: endpoint({
          rows: () => tiedGroup(new Date(TIED).toISOString()),
          nextCursor: TIED,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("pass");
      expect(check(report, "size").detail).toContain("asked for 5, received 6");
      expect(formatConformanceReport(report)).toContain(
        "PASS  size: honours the `size` parameter",
      );
    });

    it("reads the cursor and the cell as epoch milliseconds or a Date as well", async () => {
      for (const date of [TIED, new Date(TIED)]) {
        const report = await runEndpointConformance({
          url: "https://api.example.com/logs",
          manifest: timed,
          size: 5,
          // A parser that revives dates, as the SuperJSON one does.
          parse: async () => ({
            data: tiedGroup(date),
            meta: {},
            nextCursor: date,
            prevCursor: date,
          }),
          fetch: endpoint().fetch,
        });
        expect(check(report, "size").status).toBe("pass");
      }
    });

    it("reads a cursor sent as a numeric string", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: timed,
        size: 5,
        fetch: endpoint({
          rows: () => tiedGroup(new Date(TIED).toISOString()),
          nextCursor: String(TIED),
        }).fetch,
      });

      expect(check(report, "size").status).toBe("pass");
    });

    it("fails when the rows do not share the cursor value", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: timed,
        size: 5,
        fetch: endpoint({
          rows: () =>
            tiedGroup(null).map((row, i) => ({
              ...row,
              date: new Date(TIED - i * 1000).toISOString(),
            })),
          nextCursor: TIED - 5000,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("fail");
      expect(check(report, "size").detail).toContain("asked for 5, received 6");
    });

    it("fails when there is no cursor for the rows to share", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: timed,
        size: 5,
        fetch: endpoint({
          rows: () => tiedGroup(new Date(TIED).toISOString()),
          nextCursor: null,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("fail");
    });

    it("does not take a column that is not a timestamp for the cursor", async () => {
      // An offset cursor of 50 and fifty rows that all happen to carry
      // `quantity: 50` is an endpoint ignoring `size`, not a tied group.
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: timed,
        size: 5,
        fetch: endpoint({
          rows: () =>
            Array.from({ length: 50 }, (_, i) => ({
              uuid: `id-${i}`,
              date: new Date(TIED - i * 1000).toISOString(),
              quantity: 50,
            })),
          nextCursor: 50,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("fail");
    });

    it("finds the cursor column under a dotted key the row carries literally", async () => {
      // `createDrizzleHandler` projects `"timing.started"` as a flat property.
      const dotted = createTableManifest({
        schema: createTableSchema({
          uuid: col.string().label("ID"),
          "timing.started": col.timestamp().label("Started"),
        }),
        primaryKey: "uuid",
      });
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: dotted,
        size: 5,
        fetch: endpoint({
          rows: () =>
            Array.from({ length: 6 }, (_, i) => ({
              uuid: `id-${i}`,
              "timing.started": new Date(TIED).toISOString(),
            })),
          nextCursor: TIED,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("pass");
    });

    it("gives no exemption when the manifest names no timestamp column", async () => {
      // Guessing the cursor column from the rows would let any constant column
      // that happens to equal `nextCursor` pass as a tie.
      const { schema, ...rest } = timed;
      const untyped = {
        ...rest,
        schema: {
          columns: schema.columns.map(({ key, filter }) => ({ key, filter })),
        },
      };
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: untyped,
        size: 5,
        fetch: endpoint({
          rows: () => tiedGroup(new Date(TIED).toISOString()),
          nextCursor: TIED,
        }).fetch,
      });

      expect(check(report, "size").status).toBe("fail");
    });
  });

  it.each([
    ["null", null],
    ["a string", "nope"],
    ["an array", [{ uuid: "a" }]],
  ])("reports a body that is %s instead of throwing", async (_name, body) => {
    // Regression: `null` is valid JSON, passed the "has a body" guard, and the
    // next field read threw out of a function that promises not to.
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ body: () => body }).fetch,
    });

    expect(check(report, "responds").status).toBe("pass");
    expect(check(report, "response-shape").status).toBe("fail");
    expect(report.ok).toBe(false);
  });

  it.each(["toString", "constructor", "meta.toString"])(
    "does not take the inherited %s for a primary key",
    async (primaryKey) => {
      // Regression: every object has these, so rows with no such column passed
      // the check — and would all have shared one id.
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: { ...manifest(), primaryKey },
        fetch: endpoint({
          rows: () => [
            { uuid: "a", meta: {} },
            { uuid: "b", meta: {} },
          ],
        }).fetch,
      });

      expect(check(report, "primary-key").status).toBe("fail");
    },
  );

  it("catches rows missing the primary key", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ rows: () => [{ level: "info" }, { level: "error" }] })
        .fetch,
    });

    expect(check(report, "primary-key").status).toBe("fail");
    expect(check(report, "primary-key").detail).toContain("uuid");
  });

  it("catches duplicate primary keys within a page", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ rows: () => [{ uuid: "a" }, { uuid: "a" }] }).fetch,
    });

    expect(check(report, "primary-key-unique").status).toBe("fail");
  });

  it("skips the row checks when the endpoint is empty", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ rows: () => [], nextCursor: null }).fetch,
    });

    expect(check(report, "primary-key").status).toBe("skip");
  });

  it("catches a declared facet the endpoint does not compute", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ facets: true }),
      fetch: endpoint({ facets: {} }).fetch,
    });

    expect(check(report, "facets").status).toBe("fail");
    expect(check(report, "facets").detail).toContain("level");
  });

  it("only requires the facets named in facetedColumns", async () => {
    const partial: TableManifest = {
      ...manifest({ facets: true }),
      capabilities: {
        ...manifest({ facets: true }).capabilities,
        facetedColumns: [],
      },
    };
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: partial,
      fetch: endpoint({ facets: {} }).fetch,
    });

    expect(check(report, "facets").status).toBe("pass");
  });

  it("does not count inherited members as computed facets", async () => {
    // `"constructor" in {}` is true: a missing facet for such a column passed.
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: {
        ...manifest({ facets: true }),
        capabilities: {
          ...manifest({ facets: true }).capabilities,
          facetedColumns: ["constructor", "toString"],
        },
      },
      fetch: endpoint({ facets: {} }).fetch,
    });
    expect(check(report, "facets").status).toBe("fail");
    expect(check(report, "facets").detail).toContain("constructor");
    expect(check(report, "facets").detail).toContain("toString");
  });

  it("skips the facet check when facets are not declared", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ facets: false }),
      fetch: endpoint({ facets: {} }).fetch,
    });

    expect(check(report, "facets").status).toBe("skip");
  });

  it("passes declared row counts the endpoint sends", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ totalRowCount: true, filterRowCount: true }),
      fetch: endpoint().fetch,
    });

    expect(check(report, "row-counts").status).toBe("pass");
  });

  it("catches a declared row count the endpoint omits", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ totalRowCount: true, filterRowCount: true }),
      fetch: endpoint({ meta: { filterRowCount: undefined } }).fetch,
    });

    // The contract only warns about it, so the shape check still passes;
    // this is the check that holds the endpoint to its manifest.
    expect(check(report, "response-shape").status).toBe("pass");
    expect(check(report, "row-counts").status).toBe("fail");
    expect(check(report, "row-counts").detail).toBe(
      "declared but not sent as a number: meta.filterRowCount",
    );
    expect(report.ok).toBe(false);
  });

  it("catches a declared row count sent as something other than a number", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ totalRowCount: true }),
      fetch: endpoint({ meta: { totalRowCount: "100" } }).fetch,
    });

    expect(check(report, "row-counts").status).toBe("fail");
    expect(check(report, "row-counts").detail).toContain("meta.totalRowCount");
  });

  it("only requires the row counts the manifest declares", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ totalRowCount: true, filterRowCount: false }),
      fetch: endpoint({ meta: { filterRowCount: undefined } }).fetch,
    });

    expect(check(report, "row-counts").status).toBe("pass");
  });

  it("skips the row-count check when no count is declared", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ totalRowCount: false, filterRowCount: false }),
      fetch: endpoint({
        meta: { totalRowCount: undefined, filterRowCount: undefined },
      }).fetch,
    });

    expect(check(report, "row-counts").status).toBe("skip");
  });

  it("fails facets sent as a non-object without throwing", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ facets: true }),
      fetch: endpoint({ facets: 5 as unknown as Record<string, unknown> })
        .fetch,
    });

    expect(check(report, "response-shape").status).toBe("fail");
    expect(check(report, "facets").status).toBe("fail");
  });

  it.each([
    ["null", null],
    ["a string", "nope"],
    ["an array", []],
    ["`data` that is not an array", { data: "x", meta: {}, nextCursor: null }],
  ])(
    "fails paging, without throwing, when the second page is %s",
    async (_, secondPage) => {
      const fake = endpoint();
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: manifest(),
        fetch: (async (input: string, init?: RequestInit) =>
          new URLSearchParams(input.split("?")[1]).has("cursor")
            ? Response.json(secondPage)
            : fake.fetch(input, init)) as unknown as typeof fetch,
      });

      expect(check(report, "paging").status).toBe("fail");
      expect(check(report, "paging").detail).toContain("contract");
    },
  );

  describe("timeouts", () => {
    /** Never answers, but rejects once the caller's signal aborts. */
    const hangingFetch = (async (_input: string, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(init.signal!.reason),
        );
      })) as unknown as typeof fetch;

    it("fails a request that never answers instead of hanging", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: manifest(),
        fetch: hangingFetch,
        timeoutMs: 50,
      });

      expect(check(report, "responds").status).toBe("fail");
      expect(check(report, "responds").detail).toBe("no response within 0.05s");
    });

    it("also times out a fetch that ignores the signal", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: manifest(),
        fetch: (() => new Promise(() => {})) as unknown as typeof fetch,
        timeoutMs: 50,
      });

      expect(check(report, "responds").detail).toBe("no response within 0.05s");
    });

    it("times out a body that never finishes", async () => {
      const report = await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: manifest(),
        fetch: endpoint().fetch,
        parse: () => new Promise(() => {}),
        timeoutMs: 50,
      });

      expect(check(report, "responds").detail).toBe("no response within 0.05s");
    });

    it("passes the signal to fetch on every request", async () => {
      const signals: (AbortSignal | undefined)[] = [];
      const fake = endpoint();
      await runEndpointConformance({
        url: "https://api.example.com/logs",
        manifest: manifest(),
        fetch: (async (input: string, init?: RequestInit) => {
          signals.push(init?.signal ?? undefined);
          return fake.fetch(input, init);
        }) as unknown as typeof fetch,
      });

      expect(signals.length).toBeGreaterThan(1);
      for (const signal of signals) expect(signal).toBeInstanceOf(AbortSignal);
    });
  });

  it("catches a cursor the endpoint ignores", async () => {
    // Every page identical: the classic infinite scroll that never advances.
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({
        rows: () => [{ uuid: "always-the-same" }],
        nextCursor: 90,
      }).fetch,
    });

    expect(check(report, "paging").status).toBe("fail");
    expect(check(report, "paging").detail).toContain("cursor");
  });

  it("passes paging when the second page differs", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint().fetch,
    });

    expect(check(report, "paging").status).toBe("pass");
  });

  it("skips paging when the first page is the last", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ nextCursor: null }).fetch,
    });

    expect(check(report, "paging").status).toBe("skip");
  });

  it("checks backwards paging only when declared", async () => {
    const off = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ backwardPagination: false }),
      fetch: endpoint().fetch,
    });
    expect(check(off, "backward-paging").status).toBe("skip");

    const on = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ backwardPagination: true }),
      fetch: endpoint().fetch,
    });
    expect(check(on, "backward-paging").status).toBe("pass");
  });

  it("catches an endpoint that rejects `direction=prev` despite declaring it", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ backwardPagination: true }),
      fetch: endpoint({
        status: (params) => (params.get("direction") === "prev" ? 400 : null),
      }).fetch,
    });

    expect(check(report, "backward-paging").status).toBe("fail");
  });

  it("catches an endpoint that 400s on an unknown parameter", async () => {
    // The table sends view-state params (`uuid`, `live`) that never narrow the
    // result set; an endpoint that rejects unknown keys breaks on them.
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({
        status: (params) => (params.has("__dtf_unknown_param") ? 400 : null),
      }).fetch,
    });

    expect(check(report, "unknown-param").status).toBe("fail");
  });

  it("appends its query to a URL that already has one", async () => {
    const fake = endpoint();
    await runEndpointConformance({
      url: "https://api.example.com/logs?tenant=acme",
      manifest: manifest(),
      fetch: fake.fetch,
    });

    expect(fake.calls[0]).toBe(
      "https://api.example.com/logs?tenant=acme&size=5",
    );
  });

  it("uses a custom parser", async () => {
    let parsed = 0;
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint().fetch,
      parse: async (response) => {
        parsed++;
        return response.json();
      },
    });

    expect(parsed).toBeGreaterThan(0);
    expect(report.ok).toBe(true);
  });
});

describe("filter operators", () => {
  const operatorSchema = createTableSchema({
    uuid: col.string().label("ID"),
    level: col.enum(["error", "info"]).label("Level").filterable("checkbox"),
    latency: col
      .number()
      .label("Latency")
      .filterable("slider", { min: 0, max: 100 }),
  });
  const declares = (filterOperators: TableCapabilities["filterOperators"]) =>
    createTableManifest({
      schema: operatorSchema,
      primaryKey: "uuid",
      capabilities: { filterRowCount: true, filterOperators },
    });

  const all: Row[] = [
    { uuid: "a", level: "info", latency: 10 },
    { uuid: "b", level: "error", latency: 20 },
    { uuid: "c", level: "info", latency: 30 },
    { uuid: "d", level: null, latency: null },
  ];

  /** An endpoint over `all`; `read` is how it interprets each filter. */
  function server(read: {
    level?: (value: string, row: Row) => boolean;
    latency?: (value: string, row: Row) => boolean;
  }) {
    const level =
      read.level ??
      ((value, row) =>
        value.startsWith("!")
          ? row.level !== value.slice(1)
          : row.level === value);
    const latency =
      read.latency ??
      ((value, row) =>
        value.startsWith(">=")
          ? typeof row.latency === "number" && row.latency >= +value.slice(2)
          : typeof row.latency === "number" && row.latency < +value.slice(1));
    return endpoint({
      body: (params) => {
        const rows = all.filter(
          (row) =>
            (!params.has("level") || level(params.get("level")!, row)) &&
            (!params.has("latency") || latency(params.get("latency")!, row)),
        );
        return {
          data: rows,
          meta: { filterRowCount: rows.length },
          nextCursor: null,
          prevCursor: null,
        };
      },
    });
  }

  const run = (
    filterOperators: TableCapabilities["filterOperators"],
    fake: ReturnType<typeof endpoint>,
  ) =>
    runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: declares(filterOperators),
      fetch: fake.fetch,
      size: 10,
    });

  it("records nothing for an endpoint that declares none", async () => {
    const report = await run(undefined, server({}));
    expect(report.checks.map((c) => c.id)).not.toContain("operator-not");
    expect(report.checks.map((c) => c.id)).not.toContain("operator-compare");
    expect(report.checks.map((c) => c.id)).not.toContain("operators-unprobed");
  });

  it("passes an endpoint that negates and compares", async () => {
    const fake = server({});
    const report = await run(["not", "gte", "lt"], fake);
    expect(check(report, "operator-not").status).toBe("pass");
    expect(check(report, "operator-compare").status).toBe("pass");
    const queries = fake.calls.map((url) => decodeURIComponent(url));
    expect(queries).toContain(
      "https://api.example.com/logs?size=10&level=!info",
    );
    expect(queries).toContain(
      "https://api.example.com/logs?size=10&latency=>=10",
    );
    expect(queries).toContain(
      "https://api.example.com/logs?size=10&latency=<10",
    );
  });

  it("catches an endpoint that reads `!info` as a value and returns everything", async () => {
    const report = await run(
      ["not"],
      server({
        level: (value, row) => value.startsWith("!") || row.level === value,
      }),
    );
    expect(check(report, "operator-not")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining('whose level is "info"'),
    });
  });

  it("catches a negation that drops the rows with no value", async () => {
    // `NOT (level = 'info')` in SQL: NULL is neither, so the row vanishes.
    const report = await run(
      ["not"],
      server({
        level: (value, row) =>
          value.startsWith("!")
            ? row.level !== null && row.level !== value.slice(1)
            : row.level === value,
      }),
    );
    expect(check(report, "operator-not")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("exact complement"),
    });
  });

  // A log table takes rows between the three requests the counts come from.
  describe("on a table that is taking rows", () => {
    /** `server({})` over a table that gains a row on every request. */
    function growing(level: (value: string, row: Row) => boolean) {
      let requests = 0;
      return endpoint({
        body: (params) => {
          const table = [
            ...all,
            ...Array.from({ length: requests++ }, (_, i) => ({
              uuid: `new-${i}`,
              level: "error",
              latency: 5,
            })),
          ];
          const rows = table.filter(
            (row) => !params.has("level") || level(params.get("level")!, row),
          );
          return {
            data: rows,
            meta: { filterRowCount: rows.length },
            nextCursor: null,
            prevCursor: null,
          };
        },
      });
    }
    const complement = (value: string, row: Row) =>
      value.startsWith("!")
        ? row.level !== value.slice(1)
        : row.level === value;

    it("does not fail the counts for moving, and says they were not compared", async () => {
      const fake = growing(complement);
      const report = await run(["not"], fake);
      expect(check(report, "operator-not")).toMatchObject({
        status: "pass",
        detail: expect.stringContaining("the row count moved from 4 to"),
      });
      expect(report.ok).toBe(true);
    });

    it("still catches a negation that returns the rows it should drop", async () => {
      const report = await run(
        ["not"],
        growing((value, row) => value.startsWith("!") || row.level === value),
      );
      expect(check(report, "operator-not")).toMatchObject({
        status: "fail",
        detail: expect.stringContaining('whose level is "info"'),
      });
    });
  });

  it("asks for the total again only when the counts do not add up", async () => {
    const total = (fake: ReturnType<typeof endpoint>) =>
      fake.calls.filter((url) => url.endsWith("?size=10")).length;

    const exact = server({});
    await run(["not"], exact);
    expect(total(exact)).toBe(1);

    // A still table whose negation drops the rows with no value: asked again,
    // found unchanged, failed.
    const lossy = server({
      level: (value, row) =>
        value.startsWith("!")
          ? row.level !== null && row.level !== value.slice(1)
          : row.level === value,
    });
    const report = await run(["not"], lossy);
    expect(total(lossy)).toBe(2);
    expect(check(report, "operator-not").status).toBe("fail");
  });

  it("keeps the failure when the total cannot be read again", async () => {
    let totals = 0;
    const report = await run(
      ["not"],
      endpoint({
        // The first unfiltered request answers, the second one does not.
        status: (params) =>
          !params.has("level") && !params.has("__dtf_unknown_param")
            ? ++totals > 1
              ? 500
              : null
            : null,
        body: (params) => {
          const value = params.get("level");
          const rows = all.filter(
            (row) =>
              value === null ||
              (value.startsWith("!")
                ? row.level !== null && row.level !== value.slice(1)
                : row.level === value),
          );
          return {
            data: rows,
            meta: { filterRowCount: rows.length },
            nextCursor: null,
            prevCursor: null,
          };
        },
      }),
    );
    expect(totals).toBe(2);
    expect(check(report, "operator-not")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("exact complement"),
    });
  });

  it("writes the probe value with the client's escape", async () => {
    const fake = endpoint({
      rows: () => [{ uuid: "a", level: "!odd", latency: 1 }],
    });
    await run(["not"], fake);
    const queries = fake.calls.map((url) => decodeURIComponent(url));
    // `~` marks the value as literal, also after the `!` prefix.
    expect(queries).toContain(
      "https://api.example.com/logs?size=10&level=~!odd",
    );
    expect(queries).toContain(
      "https://api.example.com/logs?size=10&level=!~!odd",
    );
  });

  describe("declared operators it does not probe", () => {
    it("are named in a skip, so a pass does not read as full coverage", async () => {
      const report = await run(
        ["not", "is", "isNot", "gt", "gte", "lt", "lte"],
        server({}),
      );
      expect(check(report, "operators-unprobed")).toMatchObject({
        status: "skip",
        detail: expect.stringContaining("not probed: is, isNot, gt, lte."),
      });
      expect(report.ok).toBe(true);
    });

    it("records nothing when every declared operator is probed", async () => {
      const report = await run(["not", "gte", "lt"], server({}));
      expect(report.checks.map((c) => c.id)).not.toContain(
        "operators-unprobed",
      );
    });
  });

  it("catches a comparison the endpoint ignores", async () => {
    const report = await run(["gte", "lt"], server({ latency: () => true }));
    expect(check(report, "operator-compare")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("latency=<10"),
    });
  });

  it("fails when the endpoint rejects the operator it declared", async () => {
    const report = await run(
      ["not"],
      endpoint({
        rows: () => all,
        status: (params) => (params.get("level")?.startsWith("!") ? 400 : null),
      }),
    );
    expect(check(report, "operator-not").status).toBe("fail");
  });

  it("skips when no row offers a value to probe with", async () => {
    const report = await run(
      ["not", "gte"],
      endpoint({ rows: () => [{ uuid: "a", level: null, latency: null }] }),
    );
    expect(check(report, "operator-not").status).toBe("skip");
    expect(check(report, "operator-compare").status).toBe("skip");
  });
});

describe("multi-column sort", () => {
  const sortSchema = createTableSchema({
    uuid: col.string().label("ID"),
    date: col.timestamp().label("Date").sortable(),
    status: col.number().label("Status").sortable(),
    latency: col.number().label("Latency").sortable(),
  });
  const declares = (
    multiSort?: boolean,
    schema: { toJSON(): SchemaJSON } = sortSchema,
  ) =>
    createTableManifest({
      schema,
      primaryKey: "uuid",
      capabilities: multiSort === undefined ? {} : { multiSort },
    });

  const all: Row[] = [
    { uuid: "a", date: 1, status: 500, latency: 10 },
    { uuid: "b", date: 2, status: 200, latency: 30 },
    { uuid: "c", date: 3, status: 200, latency: 20 },
  ];

  /** An endpoint over `all` that orders by what `read` makes of `sort`. */
  function server(read: (sort: string) => { id: string; desc: boolean }[]) {
    return endpoint({
      body: (params) => {
        const sorts = params.has("sort") ? read(params.get("sort")!) : [];
        const rows = [...all].sort((a, b) => {
          for (const { id, desc } of sorts) {
            const order = Number(a[id]) - Number(b[id]);
            if (order) return desc ? -order : order;
          }
          return 0;
        });
        return { data: rows, meta: {}, nextCursor: null, prevCursor: null };
      },
    });
  }
  const entry = (text: string) => ({
    id: text.slice(0, text.lastIndexOf(".")),
    desc: text.endsWith(".desc"),
  });
  const splits = (sort: string) => sort.split(",").map(entry);
  // What a 0.0.x endpoint does: one column, which the list does not name.
  const single = (sort: string) => (sort.includes(",") ? [] : [entry(sort)]);

  const run = (manifest: TableManifest, fake: ReturnType<typeof endpoint>) =>
    runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest,
      fetch: fake.fetch,
      size: 10,
    });

  it("records nothing, and sends no list, to an endpoint that does not declare it", async () => {
    for (const manifest of [declares(), declares(false)]) {
      const fake = server(single);
      const report = await run(manifest, fake);
      expect(report.checks.map((c) => c.id)).not.toContain("multi-sort");
      expect(fake.calls.some((url) => url.includes("sort="))).toBe(false);
    }
  });

  it("passes an endpoint that reads the list entry by entry", async () => {
    const fake = server(splits);
    const report = await run(declares(true), fake);
    expect(check(report, "multi-sort")).toMatchObject({
      status: "pass",
      description: "splits a `sort` list into its entries",
    });
    // The timestamp column, the likely cursor, is the second entry.
    expect(fake.calls.map((url) => decodeURIComponent(url))).toContain(
      "https://api.example.com/logs?size=10&sort=status.asc,latency.desc",
    );
  });

  // Named for what it proves: the order within ties belongs to an endpoint's
  // cursor when it has one, so the second entry cannot be held to it.
  it("passes an endpoint that splits the list and orders by the first entry alone, and says so", async () => {
    const report = await run(
      declares(true),
      server((sort) => splits(sort).slice(0, 1)),
    );
    expect(check(report, "multi-sort")).toMatchObject({
      status: "pass",
      detail: expect.stringContaining(
        '"latency" gives the rows it left tied is not checked',
      ),
    });
  });

  it("fails an endpoint that reads the list as one column", async () => {
    const report = await run(declares(true), server(single));
    expect(check(report, "multi-sort")).toMatchObject({
      status: "fail",
      detail: expect.stringContaining("not read entry by entry"),
    });
  });

  it("fails an endpoint that rejects the list", async () => {
    const fake = endpoint({
      status: (params) => (params.get("sort")?.includes(",") ? 400 : null),
    });
    const report = await run(declares(true), fake);
    expect(check(report, "multi-sort").status).toBe("fail");
  });

  it("skips when fewer than two columns are sortable", async () => {
    const schema = createTableSchema({
      uuid: col.string().label("ID"),
      status: col.number().label("Status").sortable(),
    });
    const report = await run(declares(true, schema), server(splits));
    expect(check(report, "multi-sort").status).toBe("skip");
  });
});

describe("formatConformanceReport", () => {
  it("renders one line per check plus a total", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest({ facets: true }),
      fetch: endpoint().fetch,
    });

    const text = formatConformanceReport(report);
    expect(text).toContain("PASS  responds");
    expect(text).toContain(
      `${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped`,
    );
  });

  it("includes the detail for a failing check", async () => {
    const report = await runEndpointConformance({
      url: "https://api.example.com/logs",
      manifest: manifest(),
      fetch: endpoint({ status: () => 503 }).fetch,
    });

    expect(formatConformanceReport(report)).toContain("503");
  });
});
