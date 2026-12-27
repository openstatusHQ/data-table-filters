import { describe, expect, it, vi } from "vitest";
import { col } from "./col";
import { createTableSchema } from "./index";
import {
  createTableManifest,
  createTableManifestHandler,
  DEFAULT_CAPABILITIES,
  describeSupportedManifestVersions,
  fetchTableManifest,
  isSupportedManifestVersion,
  isValidHeaderName,
  lowestManifestVersion,
  MANIFEST_LIMITS,
  manifestETag,
  MAX_SEMVER_COMPONENT_DIGITS,
  parseSemver,
  parseTableManifest,
  parseWwwAuthenticateScheme,
  TABLE_MANIFEST_VERSION,
  TableManifestAuthError,
  TableManifestError,
  type TableManifest,
} from "./manifest";

const tableSchema = createTableSchema({
  uuid: col.string().label("ID"),
  level: col
    .enum(["error", "warn", "info"])
    .label("Level")
    .filterable("checkbox"),
  date: col.timestamp().label("Date").sortable(),
  host: col.string().label("Host").filterable("input"),
});

function manifest(overrides?: Partial<TableManifest>): TableManifest {
  return {
    ...createTableManifest({
      schema: tableSchema,
      primaryKey: "uuid",
      capabilities: { facets: true, totalRowCount: true },
    }),
    ...overrides,
  };
}

// ── createTableManifest ─────────────────────────────────────────────────────

describe("createTableManifest", () => {
  it("serializes the schema and stamps the version", () => {
    const result = createTableManifest({
      schema: tableSchema,
      primaryKey: "uuid",
    });
    expect(result.version).toBe("0.0.1");
    expect(result.schema.columns.map((c) => c.key)).toEqual([
      "uuid",
      "level",
      "date",
      "host",
    ]);
  });

  it("accepts a plain SchemaJSON as well as a builder", () => {
    const json = tableSchema.toJSON();
    expect(
      createTableManifest({ schema: json, primaryKey: "uuid" }).schema,
    ).toEqual(json);
  });

  it("defaults every capability to off", () => {
    expect(
      createTableManifest({ schema: tableSchema, primaryKey: "uuid" })
        .capabilities,
    ).toEqual(DEFAULT_CAPABILITIES);
  });

  it("merges declared capabilities over the defaults", () => {
    expect(
      createTableManifest({
        schema: tableSchema,
        primaryKey: "uuid",
        capabilities: { facets: true, chart: true },
      }).capabilities,
    ).toMatchObject({
      facets: true,
      chart: true,
      backwardPagination: false,
    });
  });

  it("refuses a primaryKey that is not a column", () => {
    expect(() =>
      createTableManifest({ schema: tableSchema, primaryKey: "nope" }),
    ).toThrow(TableManifestError);
  });

  it("omits empty optional fields rather than writing nulls", () => {
    const result = createTableManifest({
      schema: tableSchema,
      primaryKey: "uuid",
      actions: [],
    });
    expect(result).not.toHaveProperty("actions");
    expect(result).not.toHaveProperty("rowLabel");
    expect(result).not.toHaveProperty("defaults");
  });
});

// ── parseTableManifest ──────────────────────────────────────────────────────

describe("parseTableManifest", () => {
  it("round-trips a manifest through JSON", () => {
    const original = manifest();
    const parsed = parseTableManifest(JSON.parse(JSON.stringify(original)));
    expect(parsed.primaryKey).toBe("uuid");
    expect(parsed.capabilities.facets).toBe(true);
    expect(parsed.schema.columns.map((c) => c.key)).toEqual(
      original.schema.columns.map((c) => c.key),
    );
  });

  it("throws on a non-object", () => {
    expect(() => parseTableManifest(null)).toThrow(TableManifestError);
    expect(() => parseTableManifest("{}")).toThrow(TableManifestError);
  });

  it("throws when the schema has no columns", () => {
    expect(() =>
      parseTableManifest({
        schema: { version: 1, columns: [] },
        primaryKey: "a",
      }),
    ).toThrow(/no columns/);
  });

  it("throws when there are more columns than the limit", () => {
    const columns = Array.from(
      { length: MANIFEST_LIMITS.maxColumns + 1 },
      (_, i) => ({ key: `c${i}`, kind: "string", label: `C${i}` }),
    );
    expect(() =>
      parseTableManifest({
        schema: { version: 1, columns },
        primaryKey: "c0",
      }),
    ).toThrow(/over the limit/);
  });

  it("throws when primaryKey is missing or names an unknown column", () => {
    const json = manifest();
    expect(() =>
      parseTableManifest({ ...json, primaryKey: undefined }),
    ).toThrow(/primaryKey/);
    expect(() => parseTableManifest({ ...json, primaryKey: "ghost" })).toThrow(
      /primaryKey/,
    );
  });

  it("drops a column with an empty or over-long key and warns", () => {
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        schema: {
          version: 1,
          columns: [
            { key: "uuid", kind: "string", label: "ID" },
            { key: "", kind: "string", label: "Nameless" },
            { key: "x".repeat(201), kind: "string", label: "Long" },
          ],
        },
        primaryKey: "uuid",
      },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(parsed.schema.columns.map((c) => c.key)).toEqual(["uuid"]);
    expect(warnings).toHaveLength(2);
  });

  it("drops a column whose key would reach the prototype", () => {
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        schema: {
          version: 1,
          columns: [
            { key: "uuid", kind: "string", label: "ID" },
            { key: "__proto__", kind: "string", label: "Proto" },
            { key: "a.constructor.b", kind: "string", label: "Nested" },
          ],
        },
        primaryKey: "uuid",
      },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(parsed.schema.columns.map((c) => c.key)).toEqual(["uuid"]);
    expect(warnings.join(" ")).toContain("reserved key");
  });

  it("refuses a primaryKey that would reach the prototype", () => {
    // It is dropped as a column first, so the primaryKey no longer resolves —
    // which is the failure we want, rather than every row sharing one id.
    expect(() =>
      parseTableManifest({
        schema: {
          version: 1,
          columns: [{ key: "__proto__", kind: "string", label: "Proto" }],
        },
        primaryKey: "__proto__",
      }),
    ).toThrow(/no usable columns/);
  });

  it("drops a column with an empty label rather than blanking the table", () => {
    // `createTableSchema.fromJSON` rejects an empty label, which throws inside
    // the component and takes the whole table with it.
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        schema: {
          version: 1,
          columns: [
            { key: "uuid", kind: "string", label: "ID" },
            { key: "nameless", kind: "string" },
          ],
        },
        primaryKey: "uuid",
      },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(parsed.schema.columns.map((c) => c.key)).toEqual(["uuid"]);
    expect(warnings.join(" ")).toContain("empty label");
    // The survivors must actually build.
    expect(() => createTableSchema.fromJSON(parsed.schema)).not.toThrow();
  });

  it("drops a duplicate column key instead of silently overwriting", () => {
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        schema: {
          version: 1,
          columns: [
            { key: "uuid", kind: "string", label: "ID" },
            { key: "status", kind: "string", label: "First" },
            { key: "status", kind: "string", label: "Second" },
          ],
        },
        primaryKey: "uuid",
      },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(parsed.schema.columns.map((c) => c.key)).toEqual(["uuid", "status"]);
    expect(parsed.schema.columns[1]!.label).toBe("First");
    expect(warnings.join(" ")).toContain("duplicate key");
  });

  it("throws when every column was dropped", () => {
    expect(() =>
      parseTableManifest({
        schema: { version: 1, columns: [{ key: "", kind: "string" }] },
        primaryKey: "uuid",
      }),
    ).toThrow(/no usable columns/);
  });

  it("treats missing capabilities as all-off", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
    });
    expect(parsed.capabilities).toEqual(DEFAULT_CAPABILITIES);
  });

  it("coerces non-boolean capability values rather than trusting them", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      capabilities: { facets: "yes", chart: 1, totalRowCount: true },
    });
    expect(parsed.capabilities.facets).toBe(false);
    expect(parsed.capabilities.chart).toBe(false);
    expect(parsed.capabilities.totalRowCount).toBe(true);
  });

  describe("capabilities.filterOperators", () => {
    const withOperators = (
      filterOperators: unknown,
      version: unknown = TABLE_MANIFEST_VERSION,
      onWarning?: (message: string) => void,
    ) =>
      parseTableManifest(
        {
          ...manifest(),
          version,
          capabilities: { facets: true, filterOperators },
        },
        { onWarning },
      ).capabilities;

    it("is absent unless the endpoint declares it", () => {
      expect(
        createTableManifest({ schema: tableSchema, primaryKey: "uuid" }),
      ).not.toHaveProperty("capabilities.filterOperators");
      expect(parseTableManifest(manifest()).capabilities).not.toHaveProperty(
        "filterOperators",
      );
      expect(withOperators("not")).not.toHaveProperty("filterOperators");
    });

    it("is carried by createTableManifest and read back", () => {
      const created = createTableManifest({
        schema: tableSchema,
        primaryKey: "uuid",
        capabilities: { filterOperators: ["not", "gte"] },
      });
      expect(created.capabilities.filterOperators).toEqual(["not", "gte"]);
      expect(parseTableManifest(created).capabilities.filterOperators).toEqual([
        "not",
        "gte",
      ]);
    });

    it("drops names it does not know, and duplicates", () => {
      expect(
        withOperators(["not", "regex", 7, null, "gt", "not", "toString"])
          .filterOperators,
      ).toEqual(["not", "gt"]);
      expect(withOperators([]).filterOperators).toEqual([]);
    });

    it("warns about what it dropped, and still reads the rest", () => {
      const warnings: string[] = [];
      const warn = (message: string) => warnings.push(message);

      expect(
        withOperators(["not", "regex", 7], undefined, warn).filterOperators,
      ).toEqual(["not"]);
      expect(warnings).toEqual([expect.stringContaining('"regex", 7')]);

      warnings.length = 0;
      expect(
        withOperators(["not", "gt", "not"], undefined, warn).filterOperators,
      ).toEqual(["not", "gt"]);
      expect(warnings).toEqual([expect.stringContaining("repeated")]);

      warnings.length = 0;
      expect(withOperators("not", undefined, warn)).not.toHaveProperty(
        "filterOperators",
      );
      expect(warnings).toEqual([expect.stringContaining("not a list")]);
    });

    it("does not warn about a clean list, or on a manifest that predates it", () => {
      const warn = vi.fn();
      withOperators(["not", "gte"], undefined, warn);
      withOperators([], undefined, warn);
      withOperators(["regex", "not", "not"], "0.0.1", warn);
      expect(warn).not.toHaveBeenCalled();
    });

    it("is refused by createTableManifest when a name is not an operator", () => {
      expect(() =>
        createTableManifest({
          schema: tableSchema,
          primaryKey: "uuid",
          capabilities: {
            filterOperators: ["not", "regex"] as unknown as ["not"],
          },
        }),
      ).toThrow(TableManifestError);
      expect(() =>
        createTableManifest({
          schema: tableSchema,
          primaryKey: "uuid",
          capabilities: {
            filterOperators: ["toString"] as unknown as ["not"],
          },
        }),
      ).toThrow(/"toString", which is not a filter operator/);
    });

    it("is written once per name by createTableManifest", () => {
      expect(
        createTableManifest({
          schema: tableSchema,
          primaryKey: "uuid",
          capabilities: { filterOperators: ["not", "gte", "not"] },
        }).capabilities.filterOperators,
      ).toEqual(["not", "gte"]);
    });

    it.each(["0.0.1", "0.0.9", 1])(
      "is not read from a %j manifest, where the field meant nothing",
      (version) => {
        expect(withOperators(["not"], version)).not.toHaveProperty(
          "filterOperators",
        );
      },
    );

    it("is not read from a manifest with no version, which predates it", () => {
      const { version: _version, ...rest } = manifest();
      expect(
        parseTableManifest({
          ...rest,
          capabilities: { facets: true, filterOperators: ["not"] },
        }).capabilities,
      ).not.toHaveProperty("filterOperators");
    });

    it.each(["0.1.0", "0.1.3"])("is read from a %j manifest", (version) => {
      expect(withOperators(["not"], version).filterOperators).toEqual(["not"]);
    });
  });

  describe("capabilities.multiSort", () => {
    const withMultiSort = (
      multiSort: unknown,
      version: unknown = TABLE_MANIFEST_VERSION,
      onWarning?: (message: string) => void,
    ) =>
      parseTableManifest(
        {
          ...manifest(),
          version,
          capabilities: { facets: true, multiSort },
        },
        { onWarning },
      ).capabilities;
    const commaKey = createTableSchema({
      id: col.string().label("ID"),
      "a,b": col.number().label("A, B").sortable(),
    });

    it("is absent unless the endpoint declares it", () => {
      expect(
        createTableManifest({ schema: tableSchema, primaryKey: "uuid" }),
      ).not.toHaveProperty("capabilities.multiSort");
      expect(parseTableManifest(manifest()).capabilities).not.toHaveProperty(
        "multiSort",
      );
      expect(withMultiSort(false)).not.toHaveProperty("multiSort");
      expect(withMultiSort("yes")).not.toHaveProperty("multiSort");
    });

    it("warns when it is not a boolean, and only then", () => {
      const warn = vi.fn();
      withMultiSort(true, undefined, warn);
      withMultiSort(false, undefined, warn);
      withMultiSort("yes", "0.0.1", warn);
      expect(warn).not.toHaveBeenCalled();

      expect(withMultiSort("yes", undefined, warn)).not.toHaveProperty(
        "multiSort",
      );
      expect(warn.mock.calls).toEqual([
        [expect.stringContaining("multiSort: it is not a boolean")],
      ]);
    });

    it("is carried by createTableManifest and read back", () => {
      const created = createTableManifest({
        schema: tableSchema,
        primaryKey: "uuid",
        capabilities: { multiSort: true },
      });
      expect(created.capabilities.multiSort).toBe(true);
      expect(parseTableManifest(created).capabilities.multiSort).toBe(true);
    });

    it.each(["0.0.1", "0.0.9", 1])(
      "is not read from a %j manifest, where the field meant nothing",
      (version) => {
        expect(withMultiSort(true, version)).not.toHaveProperty("multiSort");
      },
    );

    it("is not read from a manifest with no version, which predates it", () => {
      const { version: _version, ...rest } = manifest();
      expect(
        parseTableManifest({
          ...rest,
          capabilities: { facets: true, multiSort: true },
        }).capabilities,
      ).not.toHaveProperty("multiSort");
    });

    it.each(["0.1.0", "0.1.3"])("is read from a %j manifest", (version) => {
      expect(withMultiSort(true, version).multiSort).toBe(true);
    });

    // `?sort=a,b.desc,c.asc` cannot say whether `a,b` is one column or two.
    it("is refused by createTableManifest when a sortable key has a comma", () => {
      expect(() =>
        createTableManifest({
          schema: commaKey,
          primaryKey: "id",
          capabilities: { multiSort: true },
        }),
      ).toThrow(/multiSort needs sortable column keys without ","/);
      // Without the flag the key is fine: a single sort is never split.
      expect(() =>
        createTableManifest({ schema: commaKey, primaryKey: "id" }),
      ).not.toThrow();
    });

    it("is read as undeclared when a sortable key has a comma", () => {
      const warnings: string[] = [];
      const parsed = parseTableManifest(
        {
          version: "0.1.0",
          schema: commaKey.toJSON(),
          primaryKey: "id",
          capabilities: { multiSort: true },
        },
        { onWarning: (message) => warnings.push(message) },
      );
      expect(parsed.capabilities).not.toHaveProperty("multiSort");
      expect(warnings).toEqual([
        expect.stringContaining("Ignored capabilities.multiSort"),
      ]);
    });
  });

  it("keeps facetedColumns as strings only", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      capabilities: { facets: true, facetedColumns: ["level", 7, null] },
    });
    expect(parsed.capabilities.facetedColumns).toEqual(["level"]);
  });

  it("drops a default sort on a column that does not exist", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      defaults: { sort: { id: "ghost", desc: true } },
    });
    expect(parsed.defaults).toBeUndefined();
  });

  it("keeps a default sort, size and visibility that resolve", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      defaults: {
        sort: { id: "date", desc: true },
        size: 40,
        columnVisibility: { host: false, ghost: false },
      },
    });
    expect(parsed.defaults).toEqual({
      sort: { id: "date", desc: true },
      size: 40,
      columnVisibility: { host: false },
    });
  });

  it("rejects a non-positive default size", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      defaults: { size: 0 },
    });
    expect(parsed.defaults).toBeUndefined();
  });

  it("drops actions with an unsafe href and warns", () => {
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        schema: tableSchema.toJSON(),
        primaryKey: "uuid",
        actions: [
          { id: "ok", label: "Replay", scope: ["row"], href: "/api/replay" },
          {
            id: "bad",
            label: "Exfiltrate",
            scope: ["row"],
            href: "https://evil.example.com/x",
          },
        ],
      },
      {
        actionValidation: { selfOrigin: "https://app.example.com" },
        onWarning: (message) => warnings.push(message),
      },
    );

    expect(parsed.actions?.map((a) => a.id)).toEqual(["ok"]);
    expect(warnings[0]).toContain("bad");
  });

  it("caps the number of actions", () => {
    const actions = Array.from(
      { length: MANIFEST_LIMITS.maxActions + 10 },
      (_, i) => ({
        id: `a${i}`,
        label: `A${i}`,
        scope: ["row"],
        href: `/api/a${i}`,
      }),
    );
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      actions,
    });
    expect(parsed.actions).toHaveLength(MANIFEST_LIMITS.maxActions);
  });

  it("drops an over-long rowLabel", () => {
    const parsed = parseTableManifest({
      schema: tableSchema.toJSON(),
      primaryKey: "uuid",
      rowLabel: "x".repeat(501),
    });
    expect(parsed.rowLabel).toBeUndefined();
  });

  it("migrates a v0 schema forward", () => {
    const parsed = parseTableManifest({
      schema: {
        columns: [
          { key: "uuid", dataType: "string", label: "ID" },
          { key: "date", dataType: "timestamp", label: "Date" },
        ],
      },
      primaryKey: "uuid",
    });
    expect(parsed.schema.version).toBe(1);
    expect(parsed.schema.columns[1]!.kind).toBe("timestamp");
  });
});

// ── Chart config ────────────────────────────────────────────────────────────

describe("chart config", () => {
  const base = {
    schema: tableSchema.toJSON(),
    primaryKey: "uuid",
    capabilities: { chart: true },
  };

  it("round-trips a well-formed chart config", () => {
    const parsed = parseTableManifest({
      ...base,
      chart: {
        columnKey: "date",
        series: [
          { key: "error", label: "Errors", color: "#f00" },
          { key: "info" },
        ],
        intervalMs: 60_000,
      },
    });

    expect(parsed.chart).toEqual({
      columnKey: "date",
      series: [
        { key: "error", label: "Errors", color: "#f00" },
        { key: "info" },
      ],
      intervalMs: 60_000,
    });
  });

  it("drops a chart pinned to a column that does not exist", () => {
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      { ...base, chart: { columnKey: "ghost", series: [{ key: "error" }] } },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(parsed.chart).toBeUndefined();
    expect(warnings[0]).toContain("columnKey");
  });

  it("drops a chart with no usable series", () => {
    const parsed = parseTableManifest({
      ...base,
      chart: { columnKey: "date", series: [{ label: "no key" }, 7] },
    });
    expect(parsed.chart).toBeUndefined();
  });

  it("keeps the valid series and discards malformed ones", () => {
    const parsed = parseTableManifest({
      ...base,
      chart: { columnKey: "date", series: [{ key: "error" }, null, { x: 1 }] },
    });
    expect(parsed.chart?.series).toEqual([{ key: "error" }]);
  });

  it("ignores a non-positive interval", () => {
    const parsed = parseTableManifest({
      ...base,
      chart: { columnKey: "date", series: [{ key: "error" }], intervalMs: 0 },
    });
    expect(parsed.chart?.intervalMs).toBeUndefined();
  });

  it("is absent when the manifest declares none", () => {
    expect(parseTableManifest(base).chart).toBeUndefined();
  });

  it("is carried through createTableManifest", () => {
    const built = createTableManifest({
      schema: tableSchema,
      primaryKey: "uuid",
      capabilities: { chart: true },
      chart: { columnKey: "date", series: [{ key: "error" }] },
    });
    expect(built.chart?.columnKey).toBe("date");
  });
});

// ── ETag ────────────────────────────────────────────────────────────────────

describe("manifestETag", () => {
  it("is stable for the same manifest", () => {
    expect(manifestETag(manifest())).toBe(manifestETag(manifest()));
  });

  it("changes when the manifest changes", () => {
    expect(manifestETag(manifest())).not.toBe(
      manifestETag(manifest({ primaryKey: "host" })),
    );
  });

  it("is a quoted entity tag", () => {
    expect(manifestETag(manifest())).toMatch(/^"[0-9a-f]+-[0-9a-f]+"$/);
  });
});

// ── Handler ─────────────────────────────────────────────────────────────────

describe("createTableManifestHandler", () => {
  it("serves the manifest with an ETag", async () => {
    const handler = createTableManifestHandler(manifest());
    const response = await handler(
      new Request("https://app.example.com/schema"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("etag")).toBeTruthy();
    expect((await response.json()).primaryKey).toBe("uuid");
  });

  it("answers 304 when the ETag matches", async () => {
    const handler = createTableManifestHandler(manifest());
    const etag = manifestETag(manifest());

    const response = await handler(
      new Request("https://app.example.com/schema", {
        headers: { "if-none-match": etag },
      }),
    );

    expect(response.status).toBe(304);
    expect(await response.text()).toBe("");
  });

  it("answers 304 for a weak tag and for a list", async () => {
    const handler = createTableManifestHandler(manifest());
    const etag = manifestETag(manifest());

    expect(
      (
        await handler(
          new Request("https://app.example.com/schema", {
            headers: { "if-none-match": `W/${etag}` },
          }),
        )
      ).status,
    ).toBe(304);

    expect(
      (
        await handler(
          new Request("https://app.example.com/schema", {
            headers: { "if-none-match": `"other", ${etag}` },
          }),
        )
      ).status,
    ).toBe(304);
  });

  it("answers 200 when the ETag does not match", async () => {
    const handler = createTableManifestHandler(manifest());
    const response = await handler(
      new Request("https://app.example.com/schema", {
        headers: { "if-none-match": '"stale"' },
      }),
    );
    expect(response.status).toBe(200);
  });

  it("calls a function manifest per request", async () => {
    const build = vi.fn(() => manifest());
    const handler = createTableManifestHandler(build);
    await handler(new Request("https://app.example.com/schema"));
    await handler(new Request("https://app.example.com/schema"));
    expect(build).toHaveBeenCalledTimes(2);
  });

  it("passes through extra headers and cache-control", async () => {
    const handler = createTableManifestHandler(manifest(), {
      cacheControl: "public, max-age=60",
      headers: { "access-control-allow-origin": "*" },
    });
    const response = await handler(
      new Request("https://app.example.com/schema"),
    );
    expect(response.headers.get("cache-control")).toBe("public, max-age=60");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
  });
});

// ── fetchTableManifest ──────────────────────────────────────────────────────

describe("fetchTableManifest", () => {
  it("fetches, validates and returns the manifest", async () => {
    const handler = createTableManifestHandler(manifest());
    const result = await fetchTableManifest("https://api.example.com/schema", {
      fetch: ((url: string) =>
        handler(new Request(url))) as unknown as typeof fetch,
    });
    expect(result.primaryKey).toBe("uuid");
  });

  it("sends resolved headers and credentials", async () => {
    const handler = createTableManifestHandler(manifest());
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      handler(new Request(url, { headers: init?.headers })),
    );

    await fetchTableManifest("https://api.example.com/schema", {
      fetch: fetchMock as unknown as typeof fetch,
      headers: async () => ({ authorization: "Bearer token" }),
      credentials: "include",
    });

    expect(fetchMock.mock.calls[0]![1]).toMatchObject({
      headers: { authorization: "Bearer token" },
      credentials: "include",
    });
  });

  it("throws TableManifestError on a non-2xx", async () => {
    const error = await fetchTableManifest("https://api.example.com/schema", {
      fetch: (async () =>
        new Response("nope", {
          status: 404,
          statusText: "Not Found",
        })) as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TableManifestError);
    expect(error.message).toContain("404");
  });

  it("throws TableManifestError on a non-JSON body", async () => {
    const error = await fetchTableManifest("https://api.example.com/schema", {
      fetch: (async () => new Response("<html/>")) as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TableManifestError);
    expect(error.message).toContain("not valid JSON");
  });

  it("throws when the payload is JSON but not a manifest", async () => {
    const error = await fetchTableManifest("https://api.example.com/schema", {
      fetch: (async () =>
        new Response(
          JSON.stringify({ hello: "world" }),
        )) as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TableManifestError);
  });

  it.each([401, 403])(
    "throws TableManifestAuthError on %i with the WWW-Authenticate scheme",
    async (status) => {
      const error = await fetchTableManifest("https://api.example.com/schema", {
        fetch: (async () =>
          new Response("", {
            status,
            headers: { "www-authenticate": 'Bearer realm="api"' },
          })) as unknown as typeof fetch,
      }).catch((e) => e);

      expect(error).toBeInstanceOf(TableManifestAuthError);
      // Still a TableManifestError, so existing catch sites keep working.
      expect(error).toBeInstanceOf(TableManifestError);
      expect(error.status).toBe(status);
      expect(error.url).toBe("https://api.example.com/schema");
      expect(error.scheme).toBe("Bearer");
      // 401 is missing or invalid credentials; 403 is a refusal, and must not
      // tell a signed-in user to add a token.
      expect(error.message).toContain(
        status === 401 ? "needs credentials" : "refused the request",
      );
      // A 403 can answer an anonymous request, so it assumes no credentials.
      if (status === 403) expect(error.message).not.toContain("credentials");
    },
  );

  it("leaves scheme undefined when the 401 names none", async () => {
    const error = await fetchTableManifest("https://api.example.com/schema", {
      fetch: (async () =>
        new Response("", { status: 401 })) as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(TableManifestAuthError);
    expect(error.scheme).toBeUndefined();
  });
});

// ── Version ─────────────────────────────────────────────────────────────────

describe("manifest version", () => {
  it("reads a manifest with no version as the current one", () => {
    const { version: _version, ...rest } = manifest();
    expect(parseTableManifest(rest).version).toBe(TABLE_MANIFEST_VERSION);
  });

  it("reads the legacy numeric version 1 as the current one", () => {
    expect(parseTableManifest({ ...manifest(), version: 1 }).version).toBe(
      TABLE_MANIFEST_VERSION,
    );
  });

  it("is 0.1.0", () => {
    expect(TABLE_MANIFEST_VERSION).toBe("0.1.0");
  });

  // An endpoint is upgraded before its clients, and a 0.0.x client refuses a
  // 0.1.0 manifest: only a manifest that needs 0.1.0 may carry it.
  describe("the version a created manifest carries", () => {
    const created = (
      capabilities?: Parameters<typeof lowestManifestVersion>[0],
    ) =>
      createTableManifest({
        schema: tableSchema,
        primaryKey: "uuid",
        capabilities: { facets: true, ...capabilities },
      });

    it.each([
      ["no capability", undefined],
      ["an empty operator list", { filterOperators: [] }],
      ["multiSort: false", { multiSort: false }],
    ] as const)("is 0.0.1 with %s", (_name, capabilities) => {
      const manifest = created(capabilities);
      expect(manifest.version).toBe("0.0.1");
      // Which is what an installed 0.0.1 client still reads.
      expect(isSupportedManifestVersion(manifest.version, "0.0.1")).toBe(true);
    });

    it.each([
      ["a filter operator", { filterOperators: ["not"] }],
      ["multiSort", { multiSort: true }],
      ["both", { filterOperators: ["gte"], multiSort: true }],
    ] as const)("is 0.1.0 with %s", (_name, capabilities) => {
      const manifest = created(capabilities);
      expect(manifest.version).toBe("0.1.0");
      expect(isSupportedManifestVersion(manifest.version, "0.0.1")).toBe(false);
      expect(parseTableManifest(manifest).capabilities).toMatchObject(
        capabilities,
      );
    });

    it("is what lowestManifestVersion says", () => {
      expect(lowestManifestVersion({})).toBe("0.0.1");
      expect(lowestManifestVersion({ filterOperators: [] })).toBe("0.0.1");
      expect(lowestManifestVersion({ multiSort: false })).toBe("0.0.1");
      expect(lowestManifestVersion({ filterOperators: ["is"] })).toBe(
        TABLE_MANIFEST_VERSION,
      );
      expect(lowestManifestVersion({ multiSort: true })).toBe(
        TABLE_MANIFEST_VERSION,
      );
    });
  });

  it.each(["0.0.1", "0.0.2", "0.0.9", "0.0.0", "0.1.0", "0.1.7"])(
    "reads version %j, which shares this build's major and 0.x minor",
    (version) => {
      expect(parseTableManifest({ ...manifest(), version }).version).toBe(
        TABLE_MANIFEST_VERSION,
      );
    },
  );

  it.each([
    "0.2.0",
    "1.0.0",
    "1",
    "abc",
    "0.0.1-beta",
    "v0.0.1",
    "",
    2,
    0,
    null,
    true,
    {},
  ])("rejects version %j", (version) => {
    expect(() => parseTableManifest({ ...manifest(), version })).toThrow(
      TableManifestError,
    );
    expect(() => parseTableManifest({ ...manifest(), version })).toThrow(
      /Unknown manifest version/,
    );
  });

  it("says which versions this build reads when it rejects one", () => {
    expect(() =>
      parseTableManifest({ ...manifest(), version: "0.2.0" }),
    ).toThrow(
      'Unknown manifest version "0.2.0". This build implements spec 0.1.0 and reads versions 0.0.x to 0.1.x, the legacy number 1, or no version.',
    );
  });

  it("ignores unknown top-level fields", () => {
    const parsed = parseTableManifest({ ...manifest(), futureField: { a: 1 } });
    expect(parsed).not.toHaveProperty("futureField");
    expect(parsed.primaryKey).toBe("uuid");
  });
});

describe("isSupportedManifestVersion", () => {
  // [manifest version, client version, supported]
  const cases: [unknown, string, boolean][] = [
    // 0.x: same major and same minor.
    ["0.0.1", "0.0.1", true],
    ["0.0.2", "0.0.1", true],
    ["0.0.9", "0.0.1", true],
    ["0.0.0", "0.0.1", true],
    ["0.1.0", "0.0.1", false],
    ["1.0.0", "0.0.1", false],
    ["0.2.5", "0.2.0", true],
    ["0.3.0", "0.2.0", false],
    // 0.x: an older minor is still read, so published versions stay readable.
    ["0.1.9", "0.2.0", true],
    ["0.0.1", "0.2.0", true],
    // 1.x and up: same major, any minor or patch.
    ["1.0.0", "1.2.0", true],
    ["1.2.0", "1.2.0", true],
    ["1.9.3", "1.2.0", true],
    ["2.0.0", "1.2.0", false],
    ["0.9.9", "1.2.0", false],
    ["10.0.0", "10.4.1", true],
    // Not plain semver.
    ["1", "0.0.1", false],
    ["0.0", "0.0.1", false],
    ["0.0.1.0", "0.0.1", false],
    ["00.0.1", "0.0.1", false],
    ["0.01.1", "0.0.1", false],
    ["0.0.1-rc.1", "0.0.1", false],
    ["0.0.1+build", "0.0.1", false],
    [" 0.0.1", "0.0.1", false],
    ["abc", "0.0.1", false],
    ["", "0.0.1", false],
    [1, "0.0.1", false],
    [null, "0.0.1", false],
    [undefined, "0.0.1", false],
    // A malformed client version supports nothing.
    ["0.0.1", "latest", false],
  ];

  it.each(cases)("%j against a %s client → %s", (version, current, ok) => {
    expect(isSupportedManifestVersion(version, current)).toBe(ok);
  });

  it("defaults to the version this build implements", () => {
    expect(isSupportedManifestVersion(TABLE_MANIFEST_VERSION)).toBe(true);
    expect(isSupportedManifestVersion("0.0.2")).toBe(true);
    expect(isSupportedManifestVersion("0.1.0")).toBe(true);
    expect(isSupportedManifestVersion("0.2.0")).toBe(false);
  });

  it.each([
    ["0.0.1", "0.0.x"],
    ["0.3.2", "0.0.x to 0.3.x"],
    ["1.2.0", "1.x.x"],
    ["latest", "latest"],
  ])("describes what a %s client reads as %s", (current, expected) => {
    expect(describeSupportedManifestVersions(current)).toBe(expected);
  });

  it("parses plain semver only", () => {
    expect(parseSemver("1.22.333")).toEqual({
      major: 1,
      minor: 22,
      patch: 333,
    });
    expect(parseSemver("1.2")).toBeNull();
    expect(parseSemver(123)).toBeNull();
  });

  it("caps each component at MAX_SEMVER_COMPONENT_DIGITS (9) digits", () => {
    expect(MAX_SEMVER_COMPONENT_DIGITS).toBe(9);
    const nine = "9".repeat(9);
    const ten = `1${"0".repeat(9)}`;
    expect(parseSemver(`${nine}.${nine}.${nine}`)).toEqual({
      major: 999_999_999,
      minor: 999_999_999,
      patch: 999_999_999,
    });
    expect(parseSemver(`${ten}.0.0`)).toBeNull();
    expect(parseSemver(`0.${ten}.0`)).toBeNull();
    expect(parseSemver(`0.0.${ten}`)).toBeNull();
    expect(isSupportedManifestVersion(`0.0.${nine}`, "0.0.1")).toBe(true);
    expect(isSupportedManifestVersion(`0.0.${ten}`, "0.0.1")).toBe(false);
  });

  it.each([
    "01.0.0",
    "0.01.0",
    "0.0.01",
    "0.0.1-rc.1",
    "0.0.1+build",
    " 0.0.1",
  ])("rejects %j", (value) => {
    expect(parseSemver(value)).toBeNull();
  });
});

// ── Auth ────────────────────────────────────────────────────────────────────

describe("auth", () => {
  it("createTableManifest leaves auth out unless given", () => {
    expect(manifest()).not.toHaveProperty("auth");
  });

  it.each([
    { type: "none" as const },
    { type: "bearer" as const },
    { type: "apiKey" as const, header: "X-Api-Key" },
  ])("createTableManifest and parseTableManifest carry $type", (auth) => {
    const created = createTableManifest({
      schema: tableSchema,
      primaryKey: "uuid",
      auth,
    });
    expect(created.auth).toEqual(auth);
    expect(
      parseTableManifest(JSON.parse(JSON.stringify(created))).auth,
    ).toEqual(auth);
  });

  it("createTableManifest throws on an apiKey header no client can send", () => {
    expect(() =>
      createTableManifest({
        schema: tableSchema,
        primaryKey: "uuid",
        auth: { type: "apiKey", header: "X Api Key" },
      }),
    ).toThrow(/not a valid HTTP header name/);
  });

  it("parseTableManifest drops extra fields from an auth object", () => {
    const parsed = parseTableManifest({
      ...manifest(),
      auth: { type: "bearer", token: "secret" },
    });
    expect(parsed.auth).toEqual({ type: "bearer" });
  });

  it.each([
    ["an unknown type", { type: "oauth2" }],
    ["a non-object", "bearer"],
    ["null", null],
    ["an apiKey with no header", { type: "apiKey" }],
    ["an apiKey with an invalid header", { type: "apiKey", header: "a:b" }],
    ["an apiKey with a CRLF header", { type: "apiKey", header: "X\r\nY" }],
    [
      "an apiKey with an over-long header",
      {
        type: "apiKey",
        header: "x".repeat(MANIFEST_LIMITS.maxHeaderNameLength + 1),
      },
    ],
  ])("parseTableManifest drops %s with a warning", (_name, auth) => {
    const onWarning = vi.fn();
    const parsed = parseTableManifest({ ...manifest(), auth }, { onWarning });
    expect(parsed).not.toHaveProperty("auth");
    expect(onWarning).toHaveBeenCalledWith(
      expect.stringContaining("Dropped the auth config"),
    );
  });
});

describe("isValidHeaderName", () => {
  it("accepts RFC 9110 tokens", () => {
    expect(isValidHeaderName("X-Api-Key")).toBe(true);
    expect(isValidHeaderName("authorization")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isValidHeaderName("")).toBe(false);
    expect(isValidHeaderName("X Api")).toBe(false);
    expect(isValidHeaderName("X:Api")).toBe(false);
    expect(isValidHeaderName("X-Ä")).toBe(false);
    expect(isValidHeaderName(42)).toBe(false);
  });
});

describe("parseWwwAuthenticateScheme", () => {
  it("reads the first scheme token", () => {
    expect(parseWwwAuthenticateScheme('Bearer realm="x"')).toBe("Bearer");
    expect(parseWwwAuthenticateScheme("Basic, Bearer")).toBe("Basic");
  });

  it("returns undefined for a missing or unusable header", () => {
    expect(parseWwwAuthenticateScheme(null)).toBeUndefined();
    expect(parseWwwAuthenticateScheme(undefined)).toBeUndefined();
    expect(parseWwwAuthenticateScheme("")).toBeUndefined();
    expect(parseWwwAuthenticateScheme('"x"')).toBeUndefined();
    expect(parseWwwAuthenticateScheme("x".repeat(51))).toBeUndefined();
  });
});
