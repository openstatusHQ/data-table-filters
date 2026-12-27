import {
  createDataTableQueryOptions,
  DataTableAuthError,
  jsonParser,
} from "@dtf/registry/lib/data-table";
import {
  createTableManifest,
  parseTableManifest,
  TableManifestAuthError,
  TableManifestError,
  type TableManifest,
} from "@dtf/registry/lib/table-schema";
import { QueryClient } from "@tanstack/react-query";
import SuperJSON from "superjson";
import { describe, expect, it, vi } from "vitest";
import { field } from "../../../lib/store/schema";
import {
  col,
  createTableSchema,
  generateFilterSchema,
} from "../../../lib/table-schema";
import { storeSortValue } from "../data-table-store-sync";
import {
  createRemoteSearchParamsSerializer,
  defaultDataEndpoint,
  describeAuthFailure,
  remoteSortField,
  schemaIdentity,
  toColumnFilters,
  withManifestDefaults,
  withoutReservedFilters,
  withRemoteParser,
} from "./data-table-remote";

function manifestWith(keys: string[]): TableManifest {
  const definition = Object.fromEntries(
    keys.map((key) => [key, col.string().label(key)]),
  );
  return createTableManifest({
    schema: createTableSchema(definition),
    primaryKey: keys[0]!,
  });
}

describe("defaultDataEndpoint", () => {
  it("strips a trailing /schema segment", () => {
    expect(defaultDataEndpoint("/api/logs/schema")).toBe("/api/logs");
  });

  it("strips a trailing /schema/ with a slash", () => {
    expect(defaultDataEndpoint("/api/logs/schema/")).toBe("/api/logs");
  });

  it("leaves an endpoint that does not end in /schema alone", () => {
    expect(defaultDataEndpoint("/api/logs/manifest")).toBe(
      "/api/logs/manifest",
    );
    expect(defaultDataEndpoint("/api/logs")).toBe("/api/logs");
  });

  it("does not strip a /schema that is not the last segment", () => {
    expect(defaultDataEndpoint("/api/schema/logs")).toBe("/api/schema/logs");
  });

  it("falls back to root rather than an empty string", () => {
    expect(defaultDataEndpoint("/schema")).toBe("/");
  });

  it("works on an absolute URL", () => {
    expect(defaultDataEndpoint("https://api.example.com/logs/schema")).toBe(
      "https://api.example.com/logs",
    );
  });
});

describe("schemaIdentity", () => {
  it("is stable for the same column set", () => {
    expect(schemaIdentity(manifestWith(["a", "b"]))).toBe(
      schemaIdentity(manifestWith(["a", "b"])),
    );
  });

  it("changes when a column is added or removed", () => {
    expect(schemaIdentity(manifestWith(["a", "b"]))).not.toBe(
      schemaIdentity(manifestWith(["a", "b", "c"])),
    );
  });

  it("changes when columns are reordered, since column order is table state", () => {
    expect(schemaIdentity(manifestWith(["a", "b"]))).not.toBe(
      schemaIdentity(manifestWith(["b", "a"])),
    );
  });

  it("ignores capability changes, which must not reset the user's sorting", () => {
    const base = manifestWith(["a", "b"]);
    const withChart: TableManifest = {
      ...base,
      capabilities: { ...base.capabilities, chart: true },
    };
    expect(schemaIdentity(withChart)).toBe(schemaIdentity(base));
  });

  it("ignores action changes", () => {
    const base = manifestWith(["a", "b"]);
    const withActions: TableManifest = {
      ...base,
      actions: [
        { id: "x", label: "X", scope: ["row"], href: "/api/actions/x" },
      ],
    };
    expect(schemaIdentity(withActions)).toBe(schemaIdentity(base));
  });
});

describe("createRemoteSearchParamsSerializer", () => {
  // The same derivation `RemoteTable` runs on a manifest's columns.
  const { definition } = generateFilterSchema(
    {
      level: col.enum(["success", "error"] as const).filterable("checkbox"),
      latency: col.number().filterable("slider", { min: 0, max: 5000 }),
      date: col.timestamp().filterable("timerange"),
      host: col.string().filterable("input"),
    },
    {
      sort: field.sort(),
      uuid: field.string(),
      live: field.boolean().default(false),
    },
  );
  const serialize = createRemoteSearchParamsSerializer(definition);
  const read = (query: string) =>
    Object.fromEntries(new URLSearchParams(query));

  it("returns an empty string when nothing is set", () => {
    expect(serialize({})).toBe("");
    expect(serialize({ level: [], host: null, sort: undefined })).toBe("");
  });

  it("writes schema keys the way the URL state does", () => {
    const query = serialize({
      level: ["success", "error"],
      latency: [100, 3000],
      host: "acme.com",
      sort: { id: "date", desc: true },
    });
    expect(query.startsWith("?")).toBe(true);
    expect(read(query)).toEqual({
      level: "success,error",
      latency: "100-3000",
      host: "acme.com",
      sort: "date.desc",
    });
  });

  it("writes a timerange as epoch milliseconds", () => {
    const query = serialize({ date: [new Date(1000), new Date(2000)] });
    expect(read(query)).toEqual({ date: "1000-2000" });
  });

  it("passes the pagination strategy's keys through", () => {
    // Regression: an allow-list serializer drops `cursor` and `direction`,
    // which are not columns, and every request is then the first page.
    const query = serialize({
      cursor: new Date(1700000000000),
      direction: "prev",
      offset: 40,
      size: 20,
    });
    expect(read(query)).toEqual({
      cursor: "1700000000000",
      direction: "prev",
      offset: "40",
      size: "20",
    });
  });

  it("keeps a zero offset", () => {
    expect(read(serialize({ offset: 0 }))).toEqual({ offset: "0" });
  });

  it("drops values it cannot write", () => {
    expect(serialize({ cursor: new Date("nope") })).toBe("");
    expect(serialize({ extra: { nested: true } })).toBe("");
  });

  it("does not resolve inherited keys as parsers", () => {
    expect(read(serialize({ toString: "x" }))).toEqual({ toString: "x" });
  });
});

describe("toColumnFilters", () => {
  it("keeps filters and drops empty ones", () => {
    expect(
      toColumnFilters({ level: ["error"], host: null, regions: [] }),
    ).toEqual([{ id: "level", value: ["error"] }]);
  });

  it("leaves out the view state that shares the URL with the filters", () => {
    // Regression: `uuid` and `live` reached the table as column filters for
    // columns that do not exist.
    expect(
      toColumnFilters({
        sort: { id: "date", desc: true },
        uuid: "abc",
        live: true,
        level: ["error"],
      }),
    ).toEqual([{ id: "level", value: ["error"] }]);
  });
});

describe("withoutReservedFilters", () => {
  const schemaOf = (definition: Parameters<typeof createTableSchema>[0]) =>
    createTableSchema(definition).toJSON();

  it("returns the same schema when no filter collides", () => {
    const schema = schemaOf({
      // A column may be *named* `uuid`; it is only a filter on it that collides.
      uuid: col.string().label("ID").notFilterable(),
      host: col.string().label("Host").filterable("input"),
    });
    const warnings: string[] = [];
    expect(withoutReservedFilters(schema, (m) => warnings.push(m))).toBe(
      schema,
    );
    expect(warnings).toEqual([]);
  });

  it("drops the filter, keeps the column, and says so", () => {
    // Regression: a filterable column keyed `uuid` shared its URL parameter
    // with the open row, so its control rendered and never applied.
    const schema = schemaOf({
      uuid: col.string().label("ID").filterable("input"),
      size: col.number().label("Size").filterable("slider", { min: 0, max: 9 }),
      host: col.string().label("Host").filterable("input"),
    });
    const warnings: string[] = [];
    const result = withoutReservedFilters(schema, (m) => warnings.push(m));

    const filters = Object.fromEntries(
      result.columns.map((column) => [column.key, column.filter?.type ?? null]),
    );
    expect(filters).toEqual({ uuid: null, size: null, host: "input" });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('"uuid"');
    // The input is not mutated.
    expect(schema.columns[0].filter).not.toBeNull();
  });

  it("drops a filter under one of the pagination strategy's keys", () => {
    // `offsetPagination` rewrites `offset` on every page, so a filter written
    // there would never reach the endpoint.
    const schema = schemaOf({
      offset: col
        .number()
        .label("Offset")
        .filterable("slider", { min: 0, max: 9 }),
      host: col.string().label("Host").filterable("input"),
    });
    expect(
      withoutReservedFilters(schema).columns.map((column) =>
        Boolean(column.filter),
      ),
    ).toEqual([true, true]);

    const warnings: string[] = [];
    const result = withoutReservedFilters(schema, (m) => warnings.push(m), [
      "offset",
    ]);
    expect(result.columns.map((column) => Boolean(column.filter))).toEqual([
      false,
      true,
    ]);
    expect(warnings).toHaveLength(1);
  });
});

describe("describeAuthFailure", () => {
  const rowsError = (scheme?: string) =>
    new DataTableAuthError({
      message: "denied",
      status: 401,
      url: "/api/logs",
      ...(scheme ? { scheme } : {}),
    });

  it("returns null for anything that is not an auth failure", () => {
    expect(describeAuthFailure(new Error("boom"))).toBeNull();
    expect(describeAuthFailure(new TableManifestError("bad"))).toBeNull();
    expect(describeAuthFailure("401")).toBeNull();
  });

  it("names the bearer scheme from the manifest", () => {
    const message = describeAuthFailure(rowsError("Basic"), { type: "bearer" });
    expect(message).toContain("needs credentials");
    expect(message).toContain("/api/logs answered 401");
    expect(message).toContain("bearer token");
    expect(message).toContain("transport.headers");
    expect(message).toContain("server-side proxy");
  });

  it("names the apiKey header from the manifest", () => {
    expect(
      describeAuthFailure(rowsError(), { type: "apiKey", header: "X-Api-Key" }),
    ).toContain('API key in the "X-Api-Key" header');
  });

  it("falls back to the WWW-Authenticate scheme", () => {
    expect(describeAuthFailure(rowsError("Bearer"))).toContain(
      '"Bearer" credentials',
    );
    expect(
      describeAuthFailure(rowsError("Bearer"), { type: "none" }),
    ).toContain('"Bearer" credentials');
  });

  it("says only 'credentials' when nothing names a scheme", () => {
    expect(describeAuthFailure(rowsError())).toContain("expects credentials.");
  });

  it("describes a manifest auth failure too", () => {
    const error = new TableManifestAuthError({
      status: 403,
      url: "/api/logs/schema",
      scheme: "Bearer",
    });
    expect(describeAuthFailure(error)).toContain(
      "/api/logs/schema answered 403",
    );
  });
});

describe("describeAuthFailure on a 403", () => {
  const forbidden = new DataTableAuthError({
    message: "denied",
    status: 403,
    url: "/api/logs",
    scheme: "Bearer",
  });

  it("says the credentials were refused, not missing", () => {
    const message = describeAuthFailure(forbidden, { type: "bearer" });
    expect(message).toContain("/api/logs answered 403");
    expect(message).toContain("refused");
    expect(message).toContain("permissions");
  });

  it("does not tell a signed-in user to add a token", () => {
    const message = describeAuthFailure(forbidden, { type: "bearer" })!;
    expect(message).not.toContain("needs credentials");
    expect(message).not.toContain("transport.headers");
    expect(message).not.toContain("bearer token");
  });

  it("words a manifest 403 the same way", () => {
    const message = describeAuthFailure(
      new TableManifestAuthError({ status: 403, url: "/api/logs/schema" }),
    )!;
    expect(message).toContain("/api/logs/schema answered 403");
    expect(message).toContain("refused");
    expect(message).not.toContain("transport.headers");
    // A 403 can answer an anonymous request: nothing claims credentials
    // were sent or understood.
    expect(message).not.toContain("understood");
    expect(message).toContain("if the request carried credentials");
  });
});

describe("remoteSortField", () => {
  const schema = createTableSchema({
    host: col.string().label("Host"),
    latency: col.number().label("Latency").sortable(),
    date: col.timestamp().label("Date").sortable(),
  });
  // What the table has sorted by: two columns.
  const sorting = [
    { id: "latency", desc: true },
    { id: "date", desc: false },
  ];
  /** The query string the table sends for `sorting` against `manifest`. */
  function requestFor(manifest: TableManifest): string {
    const filterSchema = generateFilterSchema(
      createTableSchema.fromJSON(manifest.schema).definition,
      { sort: remoteSortField(manifest.capabilities) },
    );
    const multi = filterSchema.definition.sort._config.type === "multiSort";
    return decodeURIComponent(
      createRemoteSearchParamsSerializer(filterSchema.definition)({
        sort: storeSortValue(sorting, multi),
      }),
    );
  }

  it("is the single sort field unless the endpoint declares multiSort", () => {
    expect(remoteSortField({})._config.type).toBe("sort");
    expect(remoteSortField({ multiSort: false })._config.type).toBe("sort");
    expect(remoteSortField({ multiSort: true })._config.type).toBe("multiSort");
  });

  // Regression guard: an endpoint that reads one sort would take
  // `latency.desc,date.asc` for one unknown column and not sort at all.
  it("sends an undeclared endpoint the first sort only, as it always was", () => {
    const manifest = createTableManifest({ schema, primaryKey: "host" });
    expect(requestFor(manifest)).toBe("?sort=latency.desc");
    // Also a 0.0.x endpoint that sets the flag: it meant nothing there.
    expect(
      requestFor(
        parseTableManifest({
          ...manifest,
          version: "0.0.1",
          capabilities: { multiSort: true },
        }),
      ),
    ).toBe("?sort=latency.desc");
  });

  it("sends a declaring endpoint every sort, in order", () => {
    expect(
      requestFor(
        createTableManifest({
          schema,
          primaryKey: "host",
          capabilities: { multiSort: true },
        }),
      ),
    ).toBe("?sort=latency.desc,date.asc");
  });
});

describe("withManifestDefaults", () => {
  const defaults = { sort: { id: "date", desc: true }, size: 25 };

  it("fills sort and size the search state leaves unset", () => {
    expect(withManifestDefaults({ level: null, sort: null }, defaults)).toEqual(
      { level: null, sort: { id: "date", desc: true }, size: 25 },
    );
  });

  it("keeps an explicit sort and size", () => {
    const search = { sort: { id: "host", desc: false }, size: 10 };
    expect(withManifestDefaults(search, defaults)).toBe(search);
  });

  it("returns the same object when the manifest has no defaults", () => {
    const search = { sort: null };
    expect(withManifestDefaults(search, undefined)).toBe(search);
    expect(withManifestDefaults(search, { columnVisibility: {} })).toBe(search);
  });

  it("leaves size alone under a host pagination strategy", () => {
    expect(
      withManifestDefaults({ sort: null }, defaults, { fillSize: false }),
    ).toEqual({ sort: { id: "date", desc: true } });
  });

  it("fills an empty multi-sort list with the default, as a list", () => {
    expect(withManifestDefaults({ sort: [] }, defaults)).toEqual({
      sort: [{ id: "date", desc: true }],
      size: 25,
    });
    const search = { sort: [{ id: "host", desc: false }], size: 10 };
    expect(withManifestDefaults(search, defaults)).toBe(search);
  });

  it("sends the defaults on the first request", async () => {
    const manifest = createTableManifest({
      schema: createTableSchema({
        date: col.timestamp().label("Date").sortable(),
        host: col.string().label("Host"),
      }),
      primaryKey: "host",
      defaults,
    });
    const filterSchema = generateFilterSchema(
      createTableSchema.fromJSON(manifest.schema).definition,
      { sort: field.sort() },
    );
    const requests: string[] = [];
    const fetchMock = vi.fn(async (url: string) => {
      requests.push(url);
      return Response.json({
        data: [],
        meta: {
          totalRowCount: 0,
          filterRowCount: 0,
          chartData: [],
          facets: {},
        },
        nextCursor: null,
        prevCursor: null,
      });
    });
    const options = createDataTableQueryOptions<
      Record<string, unknown>[],
      unknown
    >({
      queryKeyPrefix: "remote",
      apiEndpoint: "/api/logs",
      searchParamsSerializer: createRemoteSearchParamsSerializer(
        filterSchema.definition,
      ),
      transport: {
        fetch: fetchMock as unknown as typeof fetch,
        parseResponse: jsonParser(),
      },
    });
    await new QueryClient().fetchInfiniteQuery(
      options(
        withManifestDefaults({ sort: null, host: null }, manifest.defaults),
      ),
    );
    const params = new URL(requests[0]!, "http://x").searchParams;
    expect(params.get("sort")).toBe("date.desc");
    expect(params.get("size")).toBe("25");
  });
});

describe("withRemoteParser", () => {
  const manifest = createTableManifest({
    schema: createTableSchema({
      id: col.string().label("ID"),
      created_at: col.timestamp().label("Created"),
    }),
    primaryKey: "id",
  });
  const at = new Date("2026-01-02T03:04:05.000Z");
  const payload = {
    data: [{ id: "a", created_at: at }],
    meta: { totalRowCount: 1, filterRowCount: 1, chartData: [], facets: {} },
    nextCursor: null,
    prevCursor: null,
  };

  async function fetchRows(body: string, parseResponse?: typeof jsonParser) {
    const transport = withRemoteParser(
      {
        fetch: (async () =>
          new Response(body, {
            headers: { "content-type": "application/json" },
          })) as unknown as typeof fetch,
        ...(parseResponse ? { parseResponse: parseResponse() } : {}),
      },
      manifest.schema,
    );
    const options = createDataTableQueryOptions<
      Record<string, unknown>[],
      unknown
    >({
      queryKeyPrefix: "remote",
      apiEndpoint: "/api/rows",
      searchParamsSerializer: () => "",
      transport,
    });
    const data = await new QueryClient().fetchInfiniteQuery(options({}));
    return data.pages[0]!.data;
  }

  it("reads a SuperJSON body, as this library's handlers send it", async () => {
    const rows = await fetchRows(JSON.stringify(SuperJSON.stringify(payload)));
    expect(rows[0]!.created_at).toEqual(at);
  });

  it("reads plain JSON with ISO timestamps, reviving them from the schema", async () => {
    const rows = await fetchRows(JSON.stringify(payload));
    expect(rows[0]!.created_at).toBeInstanceOf(Date);
    expect(rows[0]!.created_at).toEqual(at);
    expect(rows[0]!.id).toBe("a");
  });

  it("lets an explicit parseResponse win", async () => {
    const rows = await fetchRows(JSON.stringify(payload), jsonParser);
    expect(rows[0]!.created_at).toBe(at.toISOString());
  });

  it("keeps the rest of the host's transport", () => {
    const headers = { authorization: "Bearer t" };
    const transport = withRemoteParser({ headers }, manifest.schema);
    expect(transport.headers).toBe(headers);
    expect(transport.parseResponse).toBeTypeOf("function");
  });
});
