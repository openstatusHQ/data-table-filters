import { col } from "@dtf/registry/lib/table-schema/col";
import { createTableSchema } from "@dtf/registry/lib/table-schema/index";
import {
  createTableManifest,
  TABLE_MANIFEST_VERSION,
  type TableCapabilities,
} from "@dtf/registry/lib/table-schema/manifest";
import SuperJSON from "superjson";
import { describe, expect, it, vi } from "vitest";
import {
  createTableMCPHandlerFromManifest,
  defaultDataUrl,
} from "../from-manifest";

const LEVELS = ["error", "warn", "info"] as const;
const SECRET = "sk-live-very-secret-key";
const MANIFEST_URL = "https://api.example.com/orders/schema";
const DATA_URL = "https://api.example.com/orders";

const tableSchema = createTableSchema({
  id: col.string().label("ID").notFilterable(),
  level: col.enum(LEVELS).label("Level").filterable("checkbox"),
  host: col.string().label("Host").filterable("input"),
  latency: col
    .number()
    .label("Latency")
    .filterable("slider", { min: 0, max: 5000 })
    .sortable(),
  status: col
    .number()
    .label("Status")
    .filterable("checkbox", {
      options: [
        { label: "200", value: 200 },
        { label: "404", value: 404 },
      ],
    }),
  active: col.boolean().label("Active").filterable("checkbox"),
  date: col.timestamp().label("Date").filterable("timerange").sortable(),
  // A filterable column on a reserved request parameter: its filter must not
  // be offered, because `size` already means page size on the wire.
  size: col.number().label("Size").filterable("input"),
});

function manifestWith(capabilities: Partial<TableCapabilities> = {}) {
  return createTableManifest({
    schema: tableSchema,
    primaryKey: "id",
    capabilities,
  });
}

const FULL = {
  facets: true,
  totalRowCount: true,
  filterRowCount: true,
};

const listBody = {
  data: [
    { id: "a", level: "error", date: "2023-11-14T22:13:20.000Z" },
    { id: "b", level: "info", date: "2023-11-14T22:13:21.000Z" },
  ],
  meta: {
    totalRowCount: 100,
    filterRowCount: 2,
    facets: {
      level: { rows: [{ value: "error", total: 1 }], total: 2 },
      host: { rows: [{ value: "x", total: 2 }], total: 2 },
    },
  },
  nextCursor: 42,
};

type Upstream = {
  manifest?: unknown;
  manifestStatus?: number;
  list?: unknown;
  listStatus?: number;
};

function stubFetch(upstream: Upstream = {}) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith(MANIFEST_URL)) {
      return new Response(
        JSON.stringify(upstream.manifest ?? manifestWith(FULL)),
        { status: upstream.manifestStatus ?? 200 },
      );
    }
    return new Response(
      upstream.listStatus && upstream.listStatus >= 400
        ? `{"error":"bad key ${SECRET}"}`
        : JSON.stringify(upstream.list ?? listBody),
      { status: upstream.listStatus ?? 200 },
    );
  });
}

function rpc(method: string, params?: unknown) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }),
  });
}

type Handler = ReturnType<typeof createTableMCPHandlerFromManifest>;

async function call(handler: Handler, method: string, params?: unknown) {
  const response = await handler(rpc(method, params));
  const text = await response.text();
  return { status: response.status, text, body: JSON.parse(text) };
}

async function listTools(handler: Handler) {
  const { body } = await call(handler, "tools/list");
  return body.result.tools;
}

async function query(handler: Handler, args: Record<string, unknown>) {
  return call(handler, "tools/call", { name: "query_table", arguments: args });
}

function setup(
  upstream?: Upstream,
  overrides?: Partial<Parameters<typeof createTableMCPHandlerFromManifest>[0]>,
) {
  const fetchMock = stubFetch(upstream);
  const handler = createTableMCPHandlerFromManifest({
    manifestUrl: MANIFEST_URL,
    headers: { "x-api-key": SECRET },
    fetch: fetchMock as unknown as typeof fetch,
    ...overrides,
  });
  return { handler, fetchMock };
}

/** The URL of the n-th upstream row request. */
function dataCall(fetchMock: ReturnType<typeof stubFetch>, index = 0): URL {
  const urls = fetchMock.mock.calls
    .map(([input]) => String(input))
    .filter((url) => !url.startsWith(MANIFEST_URL));
  return new URL(urls[index]!);
}

describe("defaultDataUrl", () => {
  it("strips a trailing /schema", () => {
    expect(defaultDataUrl(MANIFEST_URL)).toBe(DATA_URL);
    expect(defaultDataUrl(`${MANIFEST_URL}/`)).toBe(DATA_URL);
    expect(defaultDataUrl(DATA_URL)).toBe(DATA_URL);
  });

  it("strips /schema from the path when there is a query or fragment", () => {
    expect(defaultDataUrl(`${MANIFEST_URL}?tenant=1`)).toBe(
      `${DATA_URL}?tenant=1`,
    );
    expect(defaultDataUrl(`${MANIFEST_URL}/?tenant=1&x=2#top`)).toBe(
      `${DATA_URL}?tenant=1&x=2`,
    );
    expect(defaultDataUrl(`${MANIFEST_URL}#top`)).toBe(DATA_URL);
  });

  it("handles a relative manifest URL", () => {
    expect(defaultDataUrl("/api/orders/schema?tenant=1")).toBe(
      "/api/orders?tenant=1",
    );
    expect(defaultDataUrl("/schema")).toBe("/");
  });
});

describe("createTableMCPHandlerFromManifest", () => {
  describe("manifest fetch and caching", () => {
    it("fetches the manifest once and reuses it within the TTL", async () => {
      const { handler, fetchMock } = setup();
      await listTools(handler);
      await listTools(handler);
      const manifestCalls = fetchMock.mock.calls.filter(([input]) =>
        String(input).startsWith(MANIFEST_URL),
      );
      expect(manifestCalls).toHaveLength(1);
    });

    it("refetches after the TTL expires", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const { handler, fetchMock } = setup(undefined, {
          manifestTtlMs: 1000,
        });
        await listTools(handler);
        vi.setSystemTime(Date.now() + 1001);
        await listTools(handler);
        expect(fetchMock).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it("refetches every time with a TTL of 0", async () => {
      const { handler, fetchMock } = setup(undefined, { manifestTtlMs: 0 });
      await listTools(handler);
      await listTools(handler);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("does not cache a failure", async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(new Response("nope", { status: 500 }))
        .mockResolvedValue(
          new Response(JSON.stringify(manifestWith(FULL)), { status: 200 }),
        );
      const handler = createTableMCPHandlerFromManifest({
        manifestUrl: MANIFEST_URL,
        fetch: fetchMock as unknown as typeof fetch,
      });
      const first = await call(handler, "tools/list");
      expect(first.status).toBe(502);
      expect(first.body.error.message).toContain("HTTP 500");
      expect(first.body.id).toBe(7);
      expect(await listTools(handler)).toHaveLength(1);
    });

    it("reports an invalid manifest as a protocol error", async () => {
      const { handler } = setup({ manifest: { schema: "nope" } });
      const { status, body } = await call(handler, "tools/list");
      expect(status).toBe(502);
      expect(body.error.message).toMatch(/manifest is not usable/);
    });

    it("answers GET with 405 without fetching the manifest", async () => {
      const { handler, fetchMock } = setup();
      const response = await handler(
        new Request("http://localhost/api/mcp", { method: "GET" }),
      );
      expect(response.status).toBe(405);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("tool schema", () => {
    it("derives query_table from the manifest schema", async () => {
      const { handler } = setup();
      const tools = await listTools(handler);
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe("query_table");

      const props = tools[0].inputSchema.properties.filters.properties;
      expect(props.level.items.enum).toEqual([...LEVELS]);
      expect(props.host.type).toBe("string");
      expect(props.latency.items.type).toBe("number");
      expect(props.status.items.type).toBe("number");
      expect(props.active.items.type).toBe("boolean");
      expect(props.date.items.type).toBe("number");
      // Not filterable, and the reserved-key column has no filter.
      expect(props.id).toBeUndefined();
      expect(props.size.type).toBe("integer");
      expect(props.sort.properties.id.enum).toEqual(["latency", "date"]);
      expect(
        props.cursor.anyOf.map((s: { type: string }) => s.type).sort(),
      ).toEqual(["number", "string"]);
    });

    it("prepends the configured description", async () => {
      const { handler } = setup(undefined, { description: "Orders." });
      const [tool] = await listTools(handler);
      expect(tool.description.startsWith("Orders.")).toBe(true);
      expect(tool.description).toContain("level");
    });

    it("uses the configured server name", async () => {
      const { handler } = setup(undefined, { name: "orders" });
      const { body } = await call(handler, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      expect(body.result.serverInfo.name).toBe("orders");
    });
  });

  describe("upstream request encoding", () => {
    it("encodes each filter type with the wire contract's delimiters", async () => {
      const { handler, fetchMock } = setup();
      const { body } = await query(handler, {
        filters: {
          level: ["error", "warn"],
          host: "api example",
          latency: [100, 3000],
          status: [200, 404],
          active: [true],
          date: [1700000000000, 1700003600000],
          sort: { id: "date", desc: true },
          size: 5,
          cursor: "1699999999999",
        },
      });
      expect(body.result.isError).toBeUndefined();

      const url = dataCall(fetchMock);
      expect(`${url.origin}${url.pathname}`).toBe(DATA_URL);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        level: "error,warn",
        host: "api example",
        latency: "100-3000",
        status: "200,404",
        active: "true",
        date: "1700000000000-1700003600000",
        sort: "date.desc",
        size: "5",
        cursor: "1699999999999",
      });
    });

    it("sends no query string without filters", async () => {
      const { handler, fetchMock } = setup();
      await query(handler, {});
      expect(String(fetchMock.mock.calls[1]![0])).toBe(DATA_URL);
    });

    it("uses an explicit dataUrl, keeping its own query", async () => {
      const { handler, fetchMock } = setup(undefined, {
        dataUrl: "https://rows.example.com/list?tenant=1",
      });
      await query(handler, { filters: { host: "x" } });
      expect(String(fetchMock.mock.calls[1]![0])).toBe(
        "https://rows.example.com/list?tenant=1&host=x",
      );
    });

    it("rejects a sort on a column that is not sortable", async () => {
      const { handler, fetchMock } = setup();
      const { body } = await query(handler, {
        filters: { sort: { id: "host", desc: false } },
      });
      expect(body.error ?? body.result.isError).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("sends a dotted sort key with the direction after the final dot", async () => {
      const schema = createTableSchema({
        id: col.string().label("ID").notFilterable(),
        "timing.dns": col.number().label("DNS").sortable(),
      });
      const { handler, fetchMock } = setup({
        manifest: createTableManifest({ schema, primaryKey: "id" }),
      });
      for (const desc of [true, false]) {
        const { body } = await query(handler, {
          filters: { sort: { id: "timing.dns", desc } },
        });
        expect(body.result.isError).toBeUndefined();
      }
      expect(dataCall(fetchMock, 0).searchParams.get("sort")).toBe(
        "timing.dns.desc",
      );
      expect(dataCall(fetchMock, 1).searchParams.get("sort")).toBe(
        "timing.dns.asc",
      );
    });

    it("accepts a numeric cursor and round-trips a numeric nextCursor", async () => {
      const { handler, fetchMock } = setup();
      const first = await query(handler, {});
      const { nextCursor } = JSON.parse(first.body.result.content[0].text);
      expect(nextCursor).toBe(42);

      const second = await query(handler, { filters: { cursor: nextCursor } });
      expect(second.body.result.isError).toBeUndefined();
      expect(dataCall(fetchMock, 1).searchParams.get("cursor")).toBe("42");
    });

    describe("multi-column sort", () => {
      const multi = () =>
        setup({
          manifest: createTableManifest({
            schema: tableSchema,
            primaryKey: "id",
            capabilities: { ...FULL, multiSort: true },
            defaults: { sort: { id: "date", desc: true } },
          }),
        });
      const sort = [
        { id: "latency", desc: true },
        { id: "date", desc: false },
      ];

      it("takes a list of sorts when the endpoint declares multiSort", async () => {
        const { handler, fetchMock } = multi();
        const tools = await listTools(handler);
        const props = tools[0].inputSchema.properties.filters.properties;
        const [one, list] = props.sort.anyOf;
        expect(one.properties.id.enum).toEqual(["latency", "date"]);
        expect(list).toMatchObject({ type: "array", minItems: 1 });
        expect(list.items.properties.id.enum).toEqual(["latency", "date"]);
        expect(props.sort.description).toMatch(/or a list of them/);

        await query(handler, { filters: { sort } });
        expect(dataCall(fetchMock, 0).searchParams.get("sort")).toBe(
          "latency.desc,date.asc",
        );
        // One sort is the single form, and the default is filled as one.
        await query(handler, { filters: { sort: [sort[0]] } });
        expect(dataCall(fetchMock, 1).searchParams.get("sort")).toBe(
          "latency.desc",
        );
        await query(handler, {});
        expect(dataCall(fetchMock, 2).searchParams.get("sort")).toBe(
          "date.desc",
        );
      });

      // What a caller sent before the endpoint declared `multiSort`.
      it("still takes one sort that is not in a list", async () => {
        const { handler, fetchMock } = multi();
        const { body } = await query(handler, { filters: { sort: sort[0] } });
        expect(body.result.isError).toBeUndefined();
        expect(dataCall(fetchMock, 0).searchParams.get("sort")).toBe(
          "latency.desc",
        );
      });

      it("rejects an empty list", async () => {
        const { handler, fetchMock } = multi();
        const { body } = await query(handler, { filters: { sort: [] } });
        expect(body.error ?? body.result.isError).toBeTruthy();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it("rejects a list entry on a column that is not sortable", async () => {
        const { handler, fetchMock } = multi();
        const { body } = await query(handler, {
          filters: { sort: [sort[0], { id: "host", desc: false }] },
        });
        expect(body.error ?? body.result.isError).toBeTruthy();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      // An endpoint that reads one sort is never sent a list.
      it("rejects a list when the endpoint does not declare multiSort", async () => {
        const { handler, fetchMock } = setup();
        const tools = await listTools(handler);
        expect(
          tools[0].inputSchema.properties.filters.properties.sort.type,
        ).toBe("object");
        const { body } = await query(handler, { filters: { sort } });
        expect(body.error ?? body.result.isError).toBeTruthy();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    it("applies the manifest's default sort and size when the call omits them", async () => {
      const manifest = createTableManifest({
        schema: tableSchema,
        primaryKey: "id",
        capabilities: FULL,
        defaults: { sort: { id: "date", desc: true }, size: 25 },
      });
      const { handler, fetchMock } = setup({ manifest });

      await query(handler, {});
      expect(Object.fromEntries(dataCall(fetchMock, 0).searchParams)).toEqual({
        sort: "date.desc",
        size: "25",
      });

      await query(handler, {
        filters: { sort: { id: "latency", desc: false }, size: 5 },
      });
      expect(Object.fromEntries(dataCall(fetchMock, 1).searchParams)).toEqual({
        sort: "latency.asc",
        size: "5",
      });

      await query(handler, { filters: { host: "x" } });
      expect(Object.fromEntries(dataCall(fetchMock, 2).searchParams)).toEqual({
        host: "x",
        sort: "date.desc",
        size: "25",
      });
    });
  });

  describe("headers", () => {
    it("forwards headers on manifest and row requests", async () => {
      const { handler, fetchMock } = setup();
      await query(handler, {});
      expect(fetchMock).toHaveBeenCalledTimes(2);
      for (const [, init] of fetchMock.mock.calls) {
        const headers = new Headers(init?.headers);
        expect(headers.get("x-api-key")).toBe(SECRET);
        expect(headers.get("accept")).toBe("application/json");
      }
    });

    it("resolves a headers function per request", async () => {
      let n = 0;
      const { handler, fetchMock } = setup(undefined, {
        headers: async () => ({ authorization: `Bearer ${SECRET}-${++n}` }),
      });
      await query(handler, {});
      await query(handler, {});
      const values = fetchMock.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get("authorization"),
      );
      expect(values).toEqual([
        `Bearer ${SECRET}-1`,
        `Bearer ${SECRET}-2`,
        `Bearer ${SECRET}-3`,
      ]);
    });

    it("never puts the headers in any output", async () => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const outputs: string[] = [];
        for (const upstream of [
          {},
          { listStatus: 401 },
          { listStatus: 500 },
          { manifestStatus: 403 },
        ] satisfies Upstream[]) {
          const { handler } = setup(upstream);
          outputs.push((await call(handler, "tools/list")).text);
          outputs.push((await query(handler, {})).text);
          outputs.push((await query(handler, { format: "metadata" })).text);
        }
        for (const text of outputs) expect(text).not.toContain(SECRET);
        for (const spy of [log, warn, error]) {
          for (const args of spy.mock.calls) {
            expect(JSON.stringify(args)).not.toContain(SECRET);
          }
        }
      } finally {
        log.mockRestore();
        warn.mockRestore();
        error.mockRestore();
      }
    });
  });

  describe("responses", () => {
    it("handles a plain-JSON response", async () => {
      const { handler } = setup();
      const { body } = await query(handler, {});
      const output = JSON.parse(body.result.content[0].text);
      expect(output).toEqual({
        rows: listBody.data,
        total: 2,
        totalRowCount: 100,
        nextCursor: 42,
      });
    });

    it("handles a SuperJSON response", async () => {
      const payload = {
        ...listBody,
        data: [{ id: "a", level: "error", date: new Date(1700000000000) }],
      };
      const { handler } = setup({ list: SuperJSON.stringify(payload) });
      const { body } = await query(handler, {});
      const output = JSON.parse(body.result.content[0].text);
      expect(output.rows[0].date).toBe("2023-11-14T22:13:20.000Z");
    });

    it("returns facets in metadata format", async () => {
      const { handler } = setup();
      const { body } = await query(handler, { format: "metadata" });
      const output = JSON.parse(body.result.content[0].text);
      expect(output.rows).toBeUndefined();
      expect(output.total).toBe(2);
      expect(Object.keys(output.facets)).toEqual(["level", "host"]);
    });

    it("cuts a facet to its most frequent values", async () => {
      const rows = Array.from({ length: 30 }, (_, index) => ({
        value: `h${index}`,
        total: index === 4 ? 7 : 1,
      }));
      const { handler } = setup({
        list: {
          ...listBody,
          meta: { ...listBody.meta, facets: { host: { rows, total: 36 } } },
        },
      });
      const { body } = await query(handler, {
        format: "metadata",
        facetLimit: 2,
      });
      const { facets } = JSON.parse(body.result.content[0].text);
      expect(facets.host.rows).toEqual([
        { value: "h4", total: 7 },
        { value: "h0", total: 1 },
      ]);
      expect(facets.host).toMatchObject({ distinct: 30, truncated: true });
    });

    it("returns only the columns a call names", async () => {
      const { handler } = setup();
      const { body } = await query(handler, { columns: ["id", "level"] });
      expect(JSON.parse(body.result.content[0].text).rows).toEqual([
        { id: "a", level: "error" },
        { id: "b", level: "info" },
      ]);
    });

    it("lists the table's columns and refuses any other", async () => {
      const { handler, fetchMock } = setup();
      const [tool] = await listTools(handler);
      const { columns } = tool.inputSchema.properties;
      expect(columns.items.enum).toContain("level");
      fetchMock.mockClear();
      const { text } = await query(handler, { columns: ["lvl"] });
      expect(text).toContain("Columns: ");
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("answers a sort on an unsortable column with the sortable ones", async () => {
      const { handler } = setup();
      const { text } = await query(handler, {
        filters: { sort: { id: "level", desc: true } },
      });
      expect(text).toContain("Sortable columns: ");
    });

    it("offers no facetLimit without facets", async () => {
      const { handler } = setup({ manifest: manifestWith({}) });
      const [tool] = await listTools(handler);
      expect(tool.inputSchema.properties.facetLimit).toBeUndefined();
    });

    it("reports a response that breaks the list contract", async () => {
      const { handler } = setup({ list: { rows: [] } });
      const { body } = await query(handler, {});
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toBe(
        "The upstream data endpoint's response does not follow the list contract.",
      );
    });

    it("names no upstream-derived key when the contract breaks", async () => {
      // A facet key comes from the upstream response, so it is not echoed.
      const key = `leak_${SECRET}`;
      const { handler } = setup({
        list: { ...listBody, meta: { ...listBody.meta, facets: { [key]: 1 } } },
      });
      const { body } = await query(handler, {});
      expect(body.result.isError).toBe(true);
      const text: string = body.result.content[0].text;
      expect(text).toBe(
        "The upstream data endpoint's response does not follow the list contract.",
      );
      expect(text).not.toContain(SECRET);
    });

    it("reports an unreachable data endpoint", async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith(MANIFEST_URL)) {
          return new Response(JSON.stringify(manifestWith(FULL)));
        }
        throw new TypeError(`connect failed with ${SECRET}`);
      });
      const handler = createTableMCPHandlerFromManifest({
        manifestUrl: MANIFEST_URL,
        fetch: fetchMock as unknown as typeof fetch,
      });
      const { body } = await query(handler, {});
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toBe(
        "Could not reach the upstream data endpoint.",
      );
    });
  });

  describe("capability gating", () => {
    it("takes no filter operator unless the endpoint declares it", async () => {
      const { handler, fetchMock } = setup();
      const [tool] = await listTools(handler);
      expect(JSON.stringify(tool.inputSchema)).not.toContain('"operator"');

      const { body } = await query(handler, {
        filters: { level: { operator: "not", value: ["error"] } },
      });
      expect(body.error ?? body.result.isError).toBeTruthy();
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => !String(input).startsWith(MANIFEST_URL),
        ),
      ).toEqual([]);
    });

    it("sends declared filter operators as prefixes on the wire", async () => {
      const { handler, fetchMock } = setup({
        manifest: manifestWith({
          ...FULL,
          filterOperators: ["not", "is", "isNot", "gt", "gte", "lt", "lte"],
        }),
      });
      const [tool] = await listTools(handler);
      expect(JSON.stringify(tool.inputSchema.properties.filters)).toContain(
        '"operator"',
      );

      const { body } = await query(handler, {
        filters: {
          level: { operator: "not", value: ["error", "warn"] },
          host: { operator: "is", value: "api.example.com" },
          latency: { operator: "gte", value: [500] },
          status: [200, 404],
        },
      });
      expect(body.result.isError).toBeUndefined();
      expect(Object.fromEntries(dataCall(fetchMock).searchParams)).toEqual({
        level: "!error,warn",
        host: "=api.example.com",
        latency: ">=500",
        status: "200,404",
      });
    });

    it("takes one bare number under a comparison on a slider", async () => {
      const { handler, fetchMock } = setup({
        manifest: manifestWith({ ...FULL, filterOperators: ["gte", "lt"] }),
      });
      const [tool] = await listTools(handler);
      expect(
        tool.inputSchema.properties.filters.properties.latency.description,
      ).toContain("one number under gte, lt");

      const { body } = await query(handler, {
        filters: { latency: { operator: "gte", value: 500 } },
      });
      expect(body.result.isError).toBeUndefined();
      expect(dataCall(fetchMock).searchParams.get("latency")).toBe(">=500");

      // A range under a comparison is refused before anything is fetched.
      const range = await query(handler, {
        filters: { latency: { operator: "lt", value: [100, 500] } },
      });
      expect(range.body.error ?? range.body.result.isError).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it("offers no metadata format when the endpoint cannot facet", async () => {
      const { handler } = setup({ manifest: manifestWith({}) });
      const [tool] = await listTools(handler);
      expect(tool.inputSchema.properties.format.enum).toEqual(["json"]);
      expect(tool.description).not.toContain("metadata");

      const { body } = await query(handler, { format: "metadata" });
      expect(body.error ?? body.result.isError).toBeTruthy();
      expect(body.result?.content?.[0]?.text).not.toContain('"rows"');
    });

    it("leaves out counts the endpoint did not claim", async () => {
      const { handler } = setup({ manifest: manifestWith({}) });
      const { body } = await query(handler, {});
      const output = JSON.parse(body.result.content[0].text);
      expect(output).toEqual({ rows: listBody.data, nextCursor: 42 });
    });

    it("keeps only the facetedColumns the endpoint declared", async () => {
      const { handler } = setup({
        manifest: manifestWith({ ...FULL, facetedColumns: ["level"] }),
      });
      const { body } = await query(handler, { format: "metadata" });
      const output = JSON.parse(body.result.content[0].text);
      expect(Object.keys(output.facets)).toEqual(["level"]);
    });

    it("offers no sort when no column is sortable", async () => {
      const schema = createTableSchema({
        id: col.string().label("ID").notFilterable(),
        host: col.string().label("Host").filterable("input"),
      });
      const { handler } = setup({
        manifest: createTableManifest({ schema, primaryKey: "id" }),
      });
      const [tool] = await listTools(handler);
      expect(
        tool.inputSchema.properties.filters.properties.sort,
      ).toBeUndefined();
    });
  });

  describe("manifest failures", () => {
    const HEADER_VALUE = `Bearer ${SECRET}`;
    // A secret in the URL too, as some APIs take a key in the query.
    const SECRET_URL = `https://api.example.com/orders/schema?key=${SECRET}-url`;

    async function manifestError(respond: () => Promise<Response>) {
      const handler = createTableMCPHandlerFromManifest({
        manifestUrl: SECRET_URL,
        headers: { authorization: HEADER_VALUE },
        fetch: vi.fn(respond) as unknown as typeof fetch,
      });
      const { status, text, body } = await call(handler, "tools/list");
      expect(status).toBe(502);
      return { text, message: body.error.message as string };
    }

    it.each([
      [
        "a network failure",
        async () => {
          throw new TypeError(`fetch ${SECRET_URL} failed`);
        },
        "Could not reach the upstream manifest endpoint.",
      ],
      [
        "a non-2xx answer",
        async () =>
          new Response(`no ${SECRET_URL}`, { status: 500, statusText: "x" }),
        "The upstream manifest endpoint answered HTTP 500.",
      ],
      [
        "a non-JSON 200",
        async () => new Response(`<html>${SECRET_URL}</html>`),
        "The upstream manifest is not usable: the endpoint did not answer with a valid table manifest.",
      ],
      [
        "an invalid manifest",
        async () =>
          new Response(JSON.stringify({ schema: SECRET_URL, version: 1 })),
        "The upstream manifest is not usable: the endpoint did not answer with a valid table manifest.",
      ],
    ])(
      "names neither the URL nor a header value on %s",
      async (_name, respond, expected) => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        try {
          const { text, message } = await manifestError(respond);
          expect(message).toBe(expected);
          for (const leak of [SECRET, SECRET_URL, "api.example.com"]) {
            expect(text).not.toContain(leak);
          }
          for (const spy of [warn, error]) {
            for (const args of spy.mock.calls) {
              expect(JSON.stringify(args)).not.toContain(SECRET);
            }
          }
        } finally {
          warn.mockRestore();
          error.mockRestore();
        }
      },
    );
  });

  describe("authorize", () => {
    it("answers 401 JSON without touching upstream when it returns false", async () => {
      const authorize = vi.fn(() => false);
      const { handler, fetchMock } = setup(undefined, { authorize });
      const response = await handler(rpc("tools/list"));
      expect(response.status).toBe(401);
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expect(authorize).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("runs before the method check", async () => {
      const { handler } = setup(undefined, { authorize: () => false });
      const response = await handler(
        new Request("http://localhost/api/mcp", { method: "GET" }),
      );
      expect(response.status).toBe(401);
    });

    it("returns a Response from the hook as-is", async () => {
      const forbidden = new Response("no", { status: 403 });
      const { handler, fetchMock } = setup(undefined, {
        authorize: async () => forbidden,
      });
      expect(await handler(rpc("tools/list"))).toBe(forbidden);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("proceeds on true, sync or async, and receives the request", async () => {
      for (const authorize of [
        (request: Request) => request.headers.has("content-type"),
        async () => true,
      ]) {
        const { handler } = setup(undefined, { authorize });
        expect(await listTools(handler)).toHaveLength(1);
      }
    });

    it("treats a non-true value as unauthorized", async () => {
      const { handler } = setup(undefined, {
        authorize: (() => "yes") as unknown as () => boolean,
      });
      expect((await handler(rpc("tools/list"))).status).toBe(401);
    });
  });

  describe("rejected credentials", () => {
    it("turns a 401 on the data endpoint into a clear tool error", async () => {
      const { handler } = setup({ listStatus: 401 });
      const { body } = await query(handler, {});
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toBe(
        "The upstream data endpoint rejected the credentials (HTTP 401). Check the headers configured for this MCP server.",
      );
    });

    it("turns a 403 on the manifest into a protocol error", async () => {
      const { handler } = setup({ manifestStatus: 403 });
      const { status, body } = await call(handler, "tools/list");
      expect(status).toBe(502);
      expect(body.error.message).toBe(
        "The upstream manifest endpoint rejected the credentials (HTTP 403). Check the headers configured for this MCP server.",
      );
    });

    it("does not echo the upstream body on other failures", async () => {
      const { handler } = setup({ listStatus: 500 });
      const { body } = await query(handler, {});
      expect(body.result.content[0].text).toBe(
        "The upstream data endpoint answered HTTP 500.",
      );
    });
  });

  describe("shared views", () => {
    const VIEW_URL = "https://app.example.com/orders";

    it("offers no view parameter or link without a viewUrl", async () => {
      const { handler } = setup();
      const [tool] = await listTools(handler);
      expect(tool.inputSchema.properties.view).toBeUndefined();
      expect(tool.description).not.toContain("viewUrl");
      const { body } = await query(handler, { filters: { host: "x" } });
      expect(JSON.parse(body.result.content[0].text).viewUrl).toBeUndefined();
    });

    it("describes the view parameter when a viewUrl is set", async () => {
      const { handler } = setup(undefined, { viewUrl: VIEW_URL });
      const [tool] = await listTools(handler);
      expect(tool.inputSchema.properties.view.type).toBe("string");
      expect(tool.description).toContain("viewUrl");
    });

    it("returns a link to the view it queried, without paging or defaults", async () => {
      const manifest = {
        ...manifestWith(FULL),
        defaults: { sort: { id: "date", desc: true }, size: 25 },
      };
      const { handler, fetchMock } = setup({ manifest }, { viewUrl: VIEW_URL });
      const { body } = await query(handler, {
        filters: { level: ["error"], latency: [100, 500], size: 5 },
      });
      const output = JSON.parse(body.result.content[0].text);
      expect(output.viewUrl).toBe(`${VIEW_URL}?level=error&latency=100-500`);
      expect(output.filters).toBeUndefined();
      // The upstream request still carries the paging and the default sort.
      const sent = dataCall(fetchMock).searchParams;
      expect(sent.get("size")).toBe("5");
      expect(sent.get("sort")).toBe("date.desc");
    });

    it("includes the link in metadata results too", async () => {
      const { handler } = setup(undefined, { viewUrl: VIEW_URL });
      const { body } = await query(handler, {
        filters: { host: "x" },
        format: "metadata",
      });
      expect(JSON.parse(body.result.content[0].text).viewUrl).toBe(
        `${VIEW_URL}?host=x`,
      );
    });

    it("queries what a shared link shows and reports its filters", async () => {
      const { handler, fetchMock } = setup(undefined, { viewUrl: VIEW_URL });
      const { body } = await query(handler, {
        view: `${VIEW_URL}?level=error,warn&date=1700000000000-1700003600000&sort=latency.desc`,
      });
      const sent = dataCall(fetchMock).searchParams;
      expect(sent.get("level")).toBe("error,warn");
      expect(sent.get("date")).toBe("1700000000000-1700003600000");
      expect(sent.get("sort")).toBe("latency.desc");
      const output = JSON.parse(body.result.content[0].text);
      expect(output.filters).toEqual({
        level: ["error", "warn"],
        date: [1700000000000, 1700003600000],
        sort: { id: "latency", desc: true },
      });
    });

    it("lets explicit filters override the link", async () => {
      const { handler, fetchMock } = setup(undefined, { viewUrl: VIEW_URL });
      await query(handler, {
        view: "?level=error&host=a",
        filters: { host: "b" },
      });
      const sent = dataCall(fetchMock).searchParams;
      expect(sent.get("level")).toBe("error");
      expect(sent.get("host")).toBe("b");
    });

    it("refuses a link that sorts by a column the tool cannot sort", async () => {
      const { handler, fetchMock } = setup(undefined, { viewUrl: VIEW_URL });
      const { body } = await query(handler, { view: "?sort=host.desc" });
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toContain("do not fit this table");
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => !String(input).startsWith(MANIFEST_URL),
        ),
      ).toHaveLength(0);
    });

    it("answers a link to another page with an error, without querying", async () => {
      const { handler, fetchMock } = setup(undefined, { viewUrl: VIEW_URL });
      const { body } = await query(handler, {
        view: "https://elsewhere.example.com/orders?host=x",
      });
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toContain("not a view of this table");
      expect(
        fetchMock.mock.calls.filter(
          ([input]) => !String(input).startsWith(MANIFEST_URL),
        ),
      ).toHaveLength(0);
    });

    it("rejects a relative viewUrl when the handler is created", () => {
      expect(() => setup(undefined, { viewUrl: "/orders" })).toThrow(
        /absolute URL/,
      );
    });
  });

  describe("MCP Apps view", () => {
    const app = { html: "<!doctype html><title>table</title>" };

    function page(handler: Handler, search: string) {
      return call(handler, "tools/call", {
        name: "table_page",
        arguments: { search },
      });
    }

    it("adds nothing without the app option", async () => {
      const { handler } = setup();
      const tools = await listTools(handler);
      expect(tools.map((t: { name: string }) => t.name)).toEqual([
        "query_table",
      ]);
      expect(tools[0]._meta).toBeUndefined();
      const { body } = await query(handler, {});
      expect(body.result.structuredContent).toBeUndefined();
      // No resource registered: the server does not offer resources at all.
      const resources = await call(handler, "resources/list");
      expect(resources.body.error.code).toBe(-32601);
    });

    it("points query_table at the view and hides the view's tools from the model", async () => {
      const { handler } = setup(undefined, { app });
      const tools = await listTools(handler);
      const byName = Object.fromEntries(
        tools.map((t: { name: string }) => [t.name, t]),
      );
      expect(byName.query_table._meta).toEqual({
        ui: { resourceUri: "ui://data-table/table.html" },
        "ui/resourceUri": "ui://data-table/table.html",
      });
      expect(byName.table_manifest._meta).toEqual({
        ui: { visibility: ["app"] },
      });
      expect(byName.table_page._meta).toEqual({ ui: { visibility: ["app"] } });
    });

    it("serves the view as an MCP Apps resource", async () => {
      const { handler } = setup(undefined, { app });
      const list = await call(handler, "resources/list");
      expect(list.body.result.resources).toEqual([
        expect.objectContaining({
          uri: "ui://data-table/table.html",
          mimeType: "text/html;profile=mcp-app",
        }),
      ]);
      const read = await call(handler, "resources/read", {
        uri: "ui://data-table/table.html",
      });
      expect(read.body.result.contents).toEqual([
        {
          uri: "ui://data-table/table.html",
          mimeType: "text/html;profile=mcp-app",
          text: app.html,
          // No origin at all: hosts turn this into the iframe's CSP.
          _meta: {
            ui: {
              csp: {
                connectDomains: [],
                resourceDomains: [],
                frameDomains: [],
                baseUriDomains: [],
              },
            },
          },
        },
      ]);
    });

    it("gives the view the result and the query string it starts from", async () => {
      const { handler } = setup(undefined, { app });
      const { body } = await query(handler, {
        filters: { level: ["error"], size: 5, cursor: 1700000000000 },
      });
      const structured = body.result.structuredContent;
      expect(structured.rows).toHaveLength(2);
      expect(structured.total).toBe(2);
      // Paging is the view's own.
      expect(structured.viewSearch).toBe("?level=error");
      // The model still reads the text, unchanged.
      const text = JSON.parse(body.result.content[0].text);
      expect(text).not.toHaveProperty("viewSearch");
      expect(text.rows).toHaveLength(2);
    });

    it("hands the view the manifest", async () => {
      const { handler } = setup(undefined, { app });
      const { body } = await call(handler, "tools/call", {
        name: "table_manifest",
        arguments: {},
      });
      // As the server read it: the parser stamps the version it implements.
      expect(body.result.structuredContent.manifest).toEqual(
        JSON.parse(
          JSON.stringify({
            ...manifestWith(FULL),
            version: TABLE_MANIFEST_VERSION,
          }),
        ),
      );
    });

    it("passes a page through as the upstream sent it, with the server's headers", async () => {
      const { handler, fetchMock } = setup(undefined, { app });
      const { body } = await page(handler, "?level=error&cursor=42&size=10");
      expect(body.result.structuredContent).toEqual({
        status: 200,
        body: JSON.stringify(listBody),
      });
      const url = dataCall(fetchMock);
      expect(url.origin + url.pathname).toBe(DATA_URL);
      expect(Object.fromEntries(url.searchParams)).toEqual({
        level: "error",
        cursor: "42",
        size: "10",
      });
      const init = fetchMock.mock.calls.at(-1)![1]!;
      expect(new Headers(init.headers).get("x-api-key")).toBe(SECRET);
    });

    it("never forwards uuid or live, even when a column is named after one", async () => {
      const manifest = JSON.parse(JSON.stringify(manifestWith(FULL)));
      const level = manifest.schema.columns.find(
        (column: { key: string }) => column.key === "level",
      );
      manifest.schema.columns.push({ ...level, key: "uuid" });
      const { handler, fetchMock } = setup({ manifest }, { app });
      await page(handler, "?level=warn&uuid=row-1&live=true");
      expect(Object.fromEntries(dataCall(fetchMock).searchParams)).toEqual({
        level: "warn",
      });
    });

    it("forwards only the table's columns and the list parameters", async () => {
      const { handler, fetchMock } = setup(undefined, { app });
      await page(handler, "level=warn&tenant=other&debug=1&sort=latency.desc");
      expect(Object.fromEntries(dataCall(fetchMock).searchParams)).toEqual({
        level: "warn",
        sort: "latency.desc",
      });
    });

    it("keeps the status of a failed page and drops its body", async () => {
      const { handler } = setup({ listStatus: 401 }, { app });
      const { text, body } = await page(handler, "");
      expect(body.result.structuredContent).toEqual({ status: 401 });
      expect(text).not.toContain(SECRET);
    });

    it("refuses an overlong page request", async () => {
      const { handler, fetchMock } = setup(undefined, { app });
      const { body } = await page(handler, `?host=${"x".repeat(5000)}`);
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toBe("The page request is too long.");
      expect(
        fetchMock.mock.calls.filter(
          ([u]) => !String(u).startsWith(MANIFEST_URL),
        ),
      ).toHaveLength(0);
    });

    it("reports an unreachable upstream without details", async () => {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        if (String(input).startsWith(MANIFEST_URL)) {
          return new Response(JSON.stringify(manifestWith(FULL)));
        }
        throw new Error(`connect ECONNREFUSED ${SECRET}`);
      });
      const handler = createTableMCPHandlerFromManifest({
        manifestUrl: MANIFEST_URL,
        fetch: fetchMock as unknown as typeof fetch,
        app,
      });
      const { text, body } = await page(handler, "");
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toBe(
        "Could not reach the upstream data endpoint.",
      );
      expect(text).not.toContain(SECRET);
    });
  });
});
