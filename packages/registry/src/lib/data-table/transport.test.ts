import SuperJSON from "superjson";
import { describe, expect, it, vi } from "vitest";
import type { InfiniteQueryResponse } from "./create-query-options";
import {
  authFailureMessage,
  authSchemeFromHeader,
  autoParser,
  coerceRowTimestamps,
  DataTableAuthError,
  DataTableFetchError,
  jsonParser,
  offsetPagination,
  opaqueCursorPagination,
  resolveUrl,
  reviveListPayload,
  schemaJsonParser,
  superjsonParser,
  timestampCursorPagination,
  timestampKeys,
  transportFetch,
} from "./transport";

function response(
  body: string,
  init?: { status?: number; statusText?: string },
): Response {
  return new Response(body, {
    status: init?.status ?? 200,
    statusText: init?.statusText ?? "OK",
    headers: { "content-type": "application/json" },
  });
}

function page(
  overrides?: Partial<InfiniteQueryResponse<unknown[], unknown>>,
): InfiniteQueryResponse<unknown[], unknown> {
  return {
    data: [],
    meta: {
      totalRowCount: 0,
      filterRowCount: 0,
      chartData: [],
      facets: {},
    },
    nextCursor: null,
    prevCursor: null,
    ...overrides,
  };
}

// ── URL resolution ──────────────────────────────────────────────────────────

describe("resolveUrl", () => {
  it("prefixes an explicit base URL", () => {
    expect(resolveUrl({ baseUrl: "https://api.example.com" }, "/logs")).toBe(
      "https://api.example.com/logs",
    );
  });

  it("does not double the separator", () => {
    expect(resolveUrl({ baseUrl: "https://api.example.com/" }, "/logs")).toBe(
      "https://api.example.com/logs",
    );
  });

  it("inserts a separator when the path has none", () => {
    expect(resolveUrl({ baseUrl: "https://api.example.com" }, "logs")).toBe(
      "https://api.example.com/logs",
    );
  });

  it("calls a function base URL per request", () => {
    let calls = 0;
    const transport = {
      baseUrl: () => `https://api-${++calls}.example.com`,
    };
    expect(resolveUrl(transport, "/logs")).toBe(
      "https://api-1.example.com/logs",
    );
    expect(resolveUrl(transport, "/logs")).toBe(
      "https://api-2.example.com/logs",
    );
  });

  it("leaves the path alone when the base URL is empty (same origin)", () => {
    expect(resolveUrl({ baseUrl: "" }, "/logs?a=1")).toBe("/logs?a=1");
  });
});

// ── transportFetch ──────────────────────────────────────────────────────────

describe("transportFetch", () => {
  it("parses a SuperJSON payload by default, reviving Dates", async () => {
    const payload = page({
      data: [{ date: new Date("2024-01-01T00:00:00Z") }],
    });
    const fetchMock = vi.fn(async () =>
      response(JSON.stringify(SuperJSON.stringify(payload))),
    );

    const result = await transportFetch<{ date: Date }[], unknown>("/api", {
      fetch: fetchMock as unknown as typeof fetch,
    });

    expect(result.data[0]!.date).toBeInstanceOf(Date);
  });

  it("sends resolved headers and credentials", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      response(JSON.stringify(SuperJSON.stringify(page()))),
    );

    await transportFetch("/api", {
      fetch: fetchMock as unknown as typeof fetch,
      headers: async () => ({ authorization: "Bearer token" }),
      credentials: "include",
    });

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init).toMatchObject({
      headers: { authorization: "Bearer token" },
      credentials: "include",
    });
  });

  it("forwards the abort signal", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      response(JSON.stringify(SuperJSON.stringify(page()))),
    );

    await transportFetch(
      "/api",
      { fetch: fetchMock as unknown as typeof fetch },
      { signal: controller.signal },
    );

    const [, init] = fetchMock.mock.calls[0]!;
    expect(init?.signal).toBe(controller.signal);
  });

  it("throws DataTableFetchError on a non-2xx response instead of parsing it", async () => {
    const fetchMock = vi.fn(async () =>
      response("<html>Internal Server Error</html>", {
        status: 500,
        statusText: "Internal Server Error",
      }),
    );

    const error = await transportFetch("/api/logs", {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(DataTableFetchError);
    expect(error.status).toBe(500);
    expect(error.url).toBe("/api/logs");
    expect(error.body).toContain("Internal Server Error");
  });

  it("throws DataTableFetchError when the body cannot be parsed", async () => {
    const fetchMock = vi.fn(async () => response("not json at all"));

    const error = await transportFetch("/api/logs", {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(DataTableFetchError);
    expect(error.message).toContain("Could not parse");
    expect(error.cause).toBeDefined();
  });

  it.each([401, 403])(
    "throws DataTableAuthError on %i, still a DataTableFetchError",
    async (status) => {
      const fetchMock = vi.fn(
        async () =>
          new Response("denied", {
            status,
            headers: { "www-authenticate": 'Bearer realm="logs"' },
          }),
      );

      const error = await transportFetch("/api/logs", {
        fetch: fetchMock as unknown as typeof fetch,
      }).catch((e) => e);

      expect(error).toBeInstanceOf(DataTableAuthError);
      expect(error).toBeInstanceOf(DataTableFetchError);
      expect(error.status).toBe(status);
      expect(error.scheme).toBe("Bearer");
      expect(error.body).toBe("denied");
    },
  );

  it("words a 401 as missing credentials and a 403 as refused", async () => {
    const messageFor = async (status: number, statusText: string) => {
      const fetchMock = vi.fn(
        async () => new Response("", { status, statusText }),
      );
      const error = await transportFetch("/api/logs", {
        fetch: fetchMock as unknown as typeof fetch,
      }).catch((e) => e);
      return (error as Error).message;
    };

    const unauthorized = await messageFor(401, "Unauthorized");
    expect(unauthorized).toContain("needs credentials");
    expect(unauthorized).toContain("401 Unauthorized");
    expect(unauthorized).not.toContain("refused");

    const forbidden = await messageFor(403, "Forbidden");
    expect(forbidden).toContain("refused");
    expect(forbidden).toContain("403 Forbidden");
    expect(forbidden).toContain("the server does not grant access to it");
    // A 403 can answer an anonymous request too, so nothing assumes
    // credentials were sent.
    expect(forbidden).not.toContain("credentials");
    expect(forbidden).not.toContain("needs credentials");
  });

  it("leaves scheme undefined when there is no WWW-Authenticate", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 401 }));

    const error = await transportFetch("/api/logs", {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(DataTableAuthError);
    expect(error.scheme).toBeUndefined();
  });

  it("does not treat other 4xx as an auth failure", async () => {
    const fetchMock = vi.fn(async () => new Response("", { status: 404 }));

    const error = await transportFetch("/api/logs", {
      fetch: fetchMock as unknown as typeof fetch,
    }).catch((e) => e);

    expect(error).toBeInstanceOf(DataTableFetchError);
    expect(error).not.toBeInstanceOf(DataTableAuthError);
  });
});

describe("authFailureMessage", () => {
  it("omits an empty status text cleanly", () => {
    expect(authFailureMessage("/x", 401)).toBe(
      "Request to /x needs credentials (401): none were sent, or they were not valid",
    );
    expect(authFailureMessage("/x", 403)).toBe(
      "Request to /x was refused (403): the server does not grant access to it",
    );
  });
});

describe("authSchemeFromHeader", () => {
  it("reads the first scheme token", () => {
    expect(authSchemeFromHeader('Bearer realm="x", error="invalid"')).toBe(
      "Bearer",
    );
    expect(authSchemeFromHeader("Basic")).toBe("Basic");
    expect(authSchemeFromHeader("  ApiKey,Bearer")).toBe("ApiKey");
  });

  it("returns undefined for a missing or unusable header", () => {
    expect(authSchemeFromHeader(null)).toBeUndefined();
    expect(authSchemeFromHeader("")).toBeUndefined();
    expect(authSchemeFromHeader('"quoted"')).toBeUndefined();
    expect(authSchemeFromHeader("x".repeat(51))).toBeUndefined();
  });
});

// ── Parsers ─────────────────────────────────────────────────────────────────

describe("parsers", () => {
  it("jsonParser takes the body verbatim", async () => {
    const parsed = await jsonParser<{ date: string }[], unknown>()(
      response(JSON.stringify(page({ data: [{ date: "2024-01-01" }] }))),
    );
    expect(parsed.data[0]!.date).toBe("2024-01-01");
  });

  it("superjsonParser revives Dates", async () => {
    const parsed = await superjsonParser<{ at: Date }[], unknown>()(
      response(
        JSON.stringify(
          SuperJSON.stringify(page({ data: [{ at: new Date(0) }] })),
        ),
      ),
    );
    expect(parsed.data[0]!.at).toBeInstanceOf(Date);
  });

  it("schemaJsonParser revives timestamp columns from ISO strings", async () => {
    const parse = schemaJsonParser<Record<string, unknown>[], unknown>({
      columns: [
        { key: "date", kind: "timestamp" },
        { key: "host", kind: "string" },
      ],
    });

    const parsed = await parse(
      response(
        JSON.stringify(
          page({ data: [{ date: "2024-01-01T00:00:00.000Z", host: "a.com" }] }),
        ),
      ),
    );

    expect(parsed.data[0]!.date).toBeInstanceOf(Date);
    expect((parsed.data[0]!.date as Date).toISOString()).toBe(
      "2024-01-01T00:00:00.000Z",
    );
    // A string column that happens to parse as a date is left alone.
    expect(parsed.data[0]!.host).toBe("a.com");
  });

  it("schemaJsonParser is a pass-through when the schema has no timestamps", async () => {
    const parse = schemaJsonParser<Record<string, unknown>[], unknown>({
      columns: [{ key: "host", kind: "string" }],
    });
    const parsed = await parse(
      response(JSON.stringify(page({ data: [{ host: "a.com" }] }))),
    );
    expect(parsed.data[0]!.host).toBe("a.com");
  });
});

describe("autoParser", () => {
  const schema = {
    columns: [
      { key: "date", kind: "timestamp" },
      { key: "timing.start", kind: "timestamp" },
      { key: "host", kind: "string" },
    ],
  };
  const date = new Date("2026-01-02T03:04:05.000Z");
  const rows = () => [{ date, timing: { start: date }, host: "2026-01-02" }];
  type Row = { date: unknown; timing: { start: unknown }; host: unknown };
  const parse = autoParser<Row[], unknown>(schema);

  it("reads a SuperJSON string body, the way this library's handlers send it", async () => {
    const parsed = await parse(
      response(JSON.stringify(SuperJSON.stringify(page({ data: rows() })))),
    );
    expect(parsed.data[0]!.date).toEqual(date);
    expect(parsed.data[0]!.timing.start).toEqual(date);
  });

  it("reads a SuperJSON envelope sent as an object", async () => {
    const parsed = await parse(
      response(JSON.stringify(SuperJSON.serialize(page({ data: rows() })))),
    );
    expect(parsed.data[0]!.date).toEqual(date);
    expect(parsed.meta.totalRowCount).toBe(0);
  });

  it("reads plain JSON and revives ISO and epoch timestamps from the schema", async () => {
    const parsed = await parse(
      response(
        JSON.stringify(
          page({
            data: [
              {
                date: date.toISOString(),
                timing: { start: date.getTime() },
                host: "2026-01-02",
              },
            ],
          }),
        ),
      ),
    );
    expect(parsed.data[0]!.date).toEqual(date);
    expect(parsed.data[0]!.timing.start).toEqual(date);
    // Not a timestamp column, so a date-like string stays a string.
    expect(parsed.data[0]!.host).toBe("2026-01-02");
  });

  it("does not mistake a plain payload with a `json` key for an envelope", () => {
    const payload = { ...page({ data: [{ id: "a" }] }), json: "x" };
    expect(reviveListPayload(payload, []).data).toEqual([{ id: "a" }]);
  });

  it("passes a malformed body through for the contract check to report", () => {
    expect(reviveListPayload({ rows: [] }, ["date"])).toEqual({ rows: [] });
    expect(reviveListPayload(null, ["date"])).toBeNull();
  });

  it("works through transportFetch, and a non-JSON body is a parse error", async () => {
    const ok = await transportFetch<Row[], unknown>("/api", {
      fetch: (async () =>
        response(
          JSON.stringify(
            page({ data: [{ ...rows()[0]!, date: date.toISOString() }] }),
          ),
        )) as unknown as typeof fetch,
      parseResponse: parse,
    });
    expect(ok.data[0]!.date).toEqual(date);

    const error = await transportFetch("/api", {
      fetch: (async () => response("<html>")) as unknown as typeof fetch,
      parseResponse: parse,
    }).catch((e) => e);
    expect(error).toBeInstanceOf(DataTableFetchError);
    expect(error.message).toContain("Could not parse");
  });
});

describe("timestampKeys", () => {
  it("drops prototype-reaching keys at the source", () => {
    expect(
      timestampKeys({
        columns: [
          { key: "date", kind: "timestamp" },
          { key: "__proto__.x", kind: "timestamp" },
          { key: "constructor", kind: "timestamp" },
        ],
      }),
    ).toEqual(["date"]);
  });

  it("collects only timestamp columns", () => {
    expect(
      timestampKeys({
        columns: [
          { key: "date", kind: "timestamp" },
          { key: "host", kind: "string" },
          { key: "seen", kind: "timestamp" },
          { key: "unknown" },
        ],
      }),
    ).toEqual(["date", "seen"]);
  });
});

describe("coerceRowTimestamps", () => {
  it("converts ISO strings and epoch numbers", () => {
    const row = coerceRowTimestamps(
      { a: "2024-01-01T00:00:00.000Z", b: 1704067200000 },
      ["a", "b"],
    );
    expect(row.a).toBeInstanceOf(Date);
    expect(row.b).toBeInstanceOf(Date);
  });

  it("leaves an existing Date untouched", () => {
    const date = new Date(0);
    expect(coerceRowTimestamps({ a: date }, ["a"]).a).toBe(date);
  });

  it("leaves an unparseable value rather than producing Invalid Date", () => {
    expect(coerceRowTimestamps({ a: "not a date" }, ["a"]).a).toBe(
      "not a date",
    );
    expect(coerceRowTimestamps({ a: null }, ["a"]).a).toBeNull();
    expect(coerceRowTimestamps({ a: "" }, ["a"]).a).toBe("");
  });

  it("reads and writes dotted key paths", () => {
    const row = coerceRowTimestamps(
      { timing: { dns: "2024-01-01T00:00:00.000Z" } },
      ["timing.dns"],
    );
    expect(row.timing.dns).toBeInstanceOf(Date);
  });

  // The one that matters: `row["__proto__"]` IS an object, so a `typeof` guard
  // passes it and the write lands on Object.prototype — from a column key the
  // untrusted manifest chose.
  it("refuses to write through a prototype-reaching path", () => {
    const row: Record<string, unknown> = { a: 1 };
    coerceRowTimestamps(row, ["__proto__.polluted"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    coerceRowTimestamps(row, ["constructor.prototype.polluted"]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses to read through a prototype-reaching path", () => {
    const row = { __proto__: { x: "2024-01-01T00:00:00.000Z" } };
    expect(coerceRowTimestamps(row, ["__proto__.x"])).toEqual(row);
  });

  // What this actually proves: `resolveOwnPath` refuses the inherited segment,
  // so the read yields nothing and no write is attempted. Read and write share
  // one resolver, so there is one guard here rather than a second, unreachable
  // copy in the writer.
  //
  // The inherited object has to hold a *coercible* value, or the read returns
  // undefined for an unrelated reason and the test passes either way.
  it("does not write through an inherited intermediate object", () => {
    const shared = { nested: { when: "2024-01-01T00:00:00.000Z" } };
    const rowA = Object.create(shared) as Record<string, unknown>;
    const rowB = Object.create(shared) as Record<string, unknown>;

    coerceRowTimestamps(rowA, ["nested.when"]);

    // Converting it in place would change what every row sharing that
    // prototype sees.
    expect(shared.nested.when).toBe("2024-01-01T00:00:00.000Z");
    expect((rowB.nested as Record<string, unknown>).when).toBe(
      "2024-01-01T00:00:00.000Z",
    );
  });

  // A name list cannot catch this: neither segment is reserved, but the second
  // resolves an inherited method rather than the row's own data.
  it("refuses to read an inherited property through a nested path", () => {
    const shared = { meta: { toString: "2024-01-01T00:00:00.000Z" } };
    const row = Object.create(shared) as Record<string, unknown>;

    coerceRowTimestamps(row, ["meta.toString"]);

    expect(shared.meta.toString).toBe("2024-01-01T00:00:00.000Z");
  });

  it("still writes through an own intermediate object", () => {
    const row = coerceRowTimestamps(
      { timing: { dns: "2024-01-01T00:00:00.000Z" } },
      ["timing.dns"],
    );
    expect(row.timing.dns).toBeInstanceOf(Date);
  });

  it("prefers a literal dotted key over walking the path", () => {
    // `createDrizzleHandler` projects nested columns as flat dotted keys.
    const row = coerceRowTimestamps(
      { "timing.dns": "2024-01-01T00:00:00.000Z" } as Record<string, unknown>,
      ["timing.dns"],
    );
    expect(row["timing.dns"]).toBeInstanceOf(Date);
  });

  it("ignores a dotted path whose parent is missing", () => {
    const row = coerceRowTimestamps({ other: 1 } as Record<string, unknown>, [
      "timing.dns",
    ]);
    expect(row).toEqual({ other: 1 });
  });
});

// ── Pagination strategies ───────────────────────────────────────────────────

describe("timestampCursorPagination", () => {
  const strategy = timestampCursorPagination();

  it("starts at the search cursor when there is one", () => {
    const at = new Date("2024-06-01T00:00:00.000Z");
    expect(strategy.getInitialPageParam({ cursor: at })).toEqual({
      cursor: at.getTime(),
      direction: "next",
    });
  });

  it("starts at now when there is no cursor", () => {
    const before = Date.now();
    const param = strategy.getInitialPageParam({});
    expect(param.cursor).toBeGreaterThanOrEqual(before);
    expect(param.direction).toBe("next");
  });

  it("pages forwards and backwards from the response cursors", () => {
    expect(
      strategy.getNextPageParam(page({ nextCursor: 100 }), {
        cursor: 200,
        direction: "next",
      }),
    ).toEqual({ cursor: 100, direction: "next" });

    expect(
      strategy.getPreviousPageParam(page({ prevCursor: 300 }), {
        cursor: 200,
        direction: "next",
      }),
    ).toEqual({ cursor: 300, direction: "prev" });
  });

  it("ends the list when the server sends no cursor", () => {
    const param = { cursor: 1, direction: "next" as const };
    expect(strategy.getNextPageParam(page(), param)).toBeNull();
    expect(strategy.getPreviousPageParam(page(), param)).toBeNull();
  });

  // Regression: a falsy check dropped a cursor of 0, which ended live
  // polling instead of asking from the epoch again.
  it("treats a cursor of 0 as a cursor", () => {
    const param = { cursor: 0, direction: "prev" as const };
    expect(
      strategy.getPreviousPageParam(page({ prevCursor: 0 }), param),
    ).toEqual({ cursor: 0, direction: "prev" });
    expect(strategy.getNextPageParam(page({ nextCursor: 0 }), param)).toEqual({
      cursor: 0,
      direction: "next",
    });
  });

  it("writes the cursor back as a Date", () => {
    const applied = strategy.applyPageParam(
      { host: "a.com" },
      { cursor: 1704067200000, direction: "prev" },
    );
    expect(applied.cursor).toBeInstanceOf(Date);
    expect((applied.cursor as Date).getTime()).toBe(1704067200000);
    expect(applied.direction).toBe("prev");
    expect(applied.host).toBe("a.com");
  });

  it("owns the cursor and direction keys", () => {
    expect(strategy.pageParamKeys).toEqual(["cursor", "direction"]);
  });

  it("honours renamed keys", () => {
    const renamed = timestampCursorPagination({
      cursorKey: "after",
      directionKey: "dir",
    });
    expect(renamed.pageParamKeys).toEqual(["after", "dir"]);
    const applied = renamed.applyPageParam(
      {},
      { cursor: 0, direction: "next" },
    );
    expect(applied.after).toBeInstanceOf(Date);
    expect(applied.dir).toBe("next");
  });
});

describe("opaqueCursorPagination", () => {
  const strategy = opaqueCursorPagination();

  it("echoes the server cursor verbatim", () => {
    expect(strategy.getNextPageParam(page({ nextCursor: 42 }), null)).toBe(42);
  });

  it("is forward-only", () => {
    expect(
      strategy.getPreviousPageParam(page({ prevCursor: 1 }), null),
    ).toBeNull();
  });

  it("starts from null when the search carries no cursor", () => {
    expect(strategy.getInitialPageParam({})).toBeNull();
  });

  it("applies the cursor under its key", () => {
    expect(strategy.applyPageParam({ q: "x" }, "abc")).toEqual({
      q: "x",
      cursor: "abc",
    });
  });
});

describe("offsetPagination", () => {
  const strategy = offsetPagination({ size: 3 });

  it("starts at zero", () => {
    expect(strategy.getInitialPageParam({})).toBe(0);
  });

  it("prefers the server's nextCursor as the next offset", () => {
    expect(strategy.getNextPageParam(page({ nextCursor: 30 }), 0)).toBe(30);
  });

  it("accumulates the offset across pages when the server sends no cursor", () => {
    const full = page({ data: [1, 2, 3] });
    expect(strategy.getNextPageParam(full, 0)).toBe(3);
    expect(strategy.getNextPageParam(full, 3)).toBe(6);
  });

  it("stops on a short page", () => {
    expect(strategy.getNextPageParam(page({ data: [1, 2] }), 3)).toBeNull();
    expect(strategy.getNextPageParam(page({ data: [] }), 3)).toBeNull();
  });

  it("applies offset and a default size", () => {
    expect(strategy.applyPageParam({ q: "x" }, 6)).toEqual({
      q: "x",
      offset: 6,
      size: 3,
    });
  });

  it("does not override a size already in the search state", () => {
    expect(strategy.applyPageParam({ size: 50 }, 0)).toEqual({
      offset: 0,
      size: 50,
    });
  });

  it("owns only the offset key, so size stays in the cache key", () => {
    expect(strategy.pageParamKeys).toEqual(["offset"]);
  });
});
