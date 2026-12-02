import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import SuperJSON from "superjson";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConformanceReport } from "../src/lib/data-table/conformance";
import {
  col,
  createTableManifest,
  createTableSchema,
} from "../src/lib/table-schema";
import {
  authHintFromChallenge,
  createAutoParser,
  credentialsMessage,
  EXIT,
  explainAuthFailures,
  formatHuman,
  formatJson,
  main,
  parseArgs,
  parseHeader,
  readAuthHint,
  redact,
  resolveDataUrl,
  runConformanceCli,
  unexpectedErrorMessage,
  withHeaders,
  type CliReport,
} from "./conformance-cli";

const SECRET = "s3cr3t-value-never-printed";

describe("parseHeader", () => {
  it("splits on the first colon and trims", () => {
    expect(parseHeader("Authorization:  Bearer a:b ")).toEqual({
      name: "Authorization",
      value: "Bearer a:b",
    });
  });

  it("rejects a missing colon, a bad name, and an empty value", () => {
    expect(parseHeader("Authorization")).toHaveProperty("error");
    expect(parseHeader("Bad Name: x")).toHaveProperty("error");
    expect(parseHeader(": x")).toHaveProperty("error");
    expect(parseHeader("X-Key:   ")).toHaveProperty("error");
  });

  it("never echoes the value in an error", () => {
    const result = parseHeader(`not a name: ${SECRET}`);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });
});

describe("parseArgs", () => {
  const url = "https://api.example.com/logs/schema";

  it("parses a bare manifest URL", () => {
    expect(parseArgs([url])).toEqual({
      kind: "run",
      options: { manifestUrl: url, headers: [], json: false },
    });
  });

  it("collects repeated headers, --data-url and --json in either form", () => {
    const parsed = parseArgs([
      "--",
      url,
      "--header",
      "X-Api-Key: one",
      "--header=Authorization: Bearer two",
      "--data-url=/rows",
      "--json",
    ]);
    expect(parsed).toEqual({
      kind: "run",
      options: {
        manifestUrl: url,
        dataUrl: "/rows",
        headers: [
          { name: "X-Api-Key", value: "one" },
          { name: "Authorization", value: "Bearer two" },
        ],
        json: true,
      },
    });
  });

  it("never echoes what follows `=` in an unknown option", () => {
    const parsed = parseArgs([
      url,
      `--headers=Authorization: Bearer ${SECRET}`,
    ]);
    expect(parsed).toEqual({
      kind: "error",
      message: "unknown option --headers",
    });
  });

  it("returns help for -h and --help", () => {
    expect(parseArgs(["--help"])).toEqual({ kind: "help" });
    expect(parseArgs([url, "-h"])).toEqual({ kind: "help" });
  });

  it.each([
    [[], "missing <manifest-url>"],
    [[url, url], "expected one"],
    [["not-a-url"], "absolute http(s) URL"],
    [["ftp://x/schema"], "absolute http(s) URL"],
    [[url, "--header"], "--header needs a value"],
    [[url, "--data-url"], "--data-url needs a value"],
    [[url, "--data-url", "ftp://x"], "--data-url must be"],
    // Threw from `new URL` instead of being a usage error.
    [[url, "--data-url", "http://[bad"], "--data-url must be"],
    [[url, "--data-url=http://"], "--data-url must be"],
    [[url, "--verbose"], "unknown option --verbose"],
    [[url, "--header", "nocolon"], "Name: value"],
  ])("rejects %j", (argv, message) => {
    const parsed = parseArgs(argv);
    expect(parsed.kind).toBe("error");
    if (parsed.kind === "error") expect(parsed.message).toContain(message);
  });
});

describe("resolveDataUrl", () => {
  it("strips a trailing /schema, like defaultDataEndpoint", () => {
    expect(resolveDataUrl("https://x.dev/api/logs/schema")).toBe(
      "https://x.dev/api/logs",
    );
    expect(resolveDataUrl("https://x.dev/api/logs/schema/")).toBe(
      "https://x.dev/api/logs",
    );
    expect(resolveDataUrl("https://x.dev/schema")).toBe("https://x.dev/");
  });

  it("keeps the query string and leaves other paths alone", () => {
    expect(resolveDataUrl("https://x.dev/api/schema?table=a")).toBe(
      "https://x.dev/api?table=a",
    );
    expect(resolveDataUrl("https://x.dev/api/manifest.json")).toBe(
      "https://x.dev/api/manifest.json",
    );
  });

  it("resolves --data-url relative to the manifest", () => {
    expect(resolveDataUrl("https://x.dev/api/logs/schema", "/rows")).toBe(
      "https://x.dev/rows",
    );
    expect(
      resolveDataUrl("https://x.dev/a/schema", "https://other.dev/rows"),
    ).toBe("https://other.dev/rows");
  });
});

describe("withHeaders", () => {
  it("adds every header to every request, keeping the caller's", async () => {
    const seen: Headers[] = [];
    const base = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen.push(new Headers(init?.headers));
      return new Response("{}");
    }) as typeof fetch;
    const send = withHeaders(base, [
      { name: "X-Api-Key", value: "k" },
      { name: "Authorization", value: "Bearer t" },
    ]);
    await send("https://x.dev", { headers: { accept: "application/json" } });
    await send("https://x.dev");
    expect(seen.map((h) => h.get("x-api-key"))).toEqual(["k", "k"]);
    expect(seen[0]!.get("authorization")).toBe("Bearer t");
    expect(seen[0]!.get("accept")).toBe("application/json");
  });

  it("returns the fetch unchanged with no headers", () => {
    expect(withHeaders(fetch, [])).toBe(fetch);
  });
});

describe("createAutoParser", () => {
  it("reads plain JSON as-is", async () => {
    const parser = createAutoParser();
    const body = { data: [{ date: "2026-01-01T00:00:00.000Z" }], meta: {} };
    expect(await parser.parse(Response.json(body))).toEqual(body);
    expect(parser.encoding()).toBe("json");
  });

  it("unwraps a SuperJSON envelope", async () => {
    const parser = createAutoParser();
    const date = new Date("2026-01-01T00:00:00.000Z");
    const parsed = await parser.parse(
      Response.json(SuperJSON.serialize({ data: [{ date }], meta: {} })),
    );
    expect(parsed).toEqual({ data: [{ date }], meta: {} });
    expect(parser.encoding()).toBe("superjson");
  });

  it("unwraps the JSON string the bundled routes send", async () => {
    // `Response.json(SuperJSON.stringify(payload))`, as in the example routes:
    // `response.json()` yields a string, and only `superjsonParser` reads it.
    const parser = createAutoParser();
    const date = new Date("2026-01-01T00:00:00.000Z");
    const parsed = await parser.parse(
      Response.json(SuperJSON.stringify({ data: [{ date }], meta: {} })),
    );
    expect(parsed).toEqual({ data: [{ date }], meta: {} });
    expect(parser.encoding()).toBe("superjson");
  });

  it("leaves a string that is not a SuperJSON envelope as the string", async () => {
    for (const body of ["not json", JSON.stringify({ data: [], meta: {} })]) {
      const parser = createAutoParser();
      expect(await parser.parse(Response.json(body))).toBe(body);
      expect(parser.encoding()).toBe("json");
    }
  });
});

describe("redaction", () => {
  const headers = [{ name: "Authorization", value: `Bearer ${SECRET}` }];

  it("blanks every header value out of a message", () => {
    expect(
      redact(`bad value "Bearer ${SECRET}" twice Bearer ${SECRET}`, headers),
    ).toBe('bad value "<hidden>" twice <hidden>');
  });

  it("leaves a short value alone inside a longer token, so details stay readable", () => {
    const short = [{ name: "X-Tenant", value: "1" }];
    expect(redact("endpoint requires credentials (got 401)", short)).toBe(
      "endpoint requires credentials (got 401)",
    );
  });

  it("blanks a short value where it stands alone", () => {
    // Length is not proof that a value is not a credential.
    const short = [{ name: "X-Api-Key", value: "a.b" }];
    expect(redact('invalid header value "a.b" for key=a.b', short)).toBe(
      'invalid header value "<hidden>" for key=<hidden>',
    );
    // The dot is literal, not a wildcard, and a longer word is left alone.
    expect(redact("axb and a.bc", short)).toBe("axb and a.bc");
  });

  it("still blanks a real token next to a short value", () => {
    const mixed = [
      { name: "X-Tenant", value: "1" },
      { name: "X-Key", value: SECRET },
    ];
    expect(redact(`got 401 for key=${SECRET}`, mixed)).toBe(
      "got 401 for key=<hidden>",
    );
  });

  it("prints an unexpected error as one line without header values", () => {
    const message = unexpectedErrorMessage(
      new Error(`boom\n  at Bearer ${SECRET}`),
      ["https://x.dev/schema", "--header", `Authorization: Bearer ${SECRET}`],
    );
    expect(message).toBe("conformance: unexpected error: boom at <hidden>");
    expect(unexpectedErrorMessage("plain")).toBe(
      "conformance: unexpected error: plain",
    );
    expect(unexpectedErrorMessage(new Error(""))).toBe(
      "conformance: unexpected error",
    );
  });
});

describe("auth", () => {
  it("reads a manifest's auth field defensively", () => {
    expect(readAuthHint({ auth: { type: "bearer" } })).toEqual({
      type: "bearer",
    });
    expect(readAuthHint({ auth: { type: "apiKey", header: "X-Key" } })).toEqual(
      { type: "apiKey", header: "X-Key" },
    );
    expect(readAuthHint({ auth: { type: "apiKey" } })).toBeUndefined();
    expect(
      readAuthHint({ auth: { type: "apiKey", header: "bad header" } }),
    ).toBeUndefined();
    expect(readAuthHint({})).toBeUndefined();
    expect(readAuthHint(null)).toBeUndefined();
  });

  it("reads a bearer hint from a WWW-Authenticate challenge", () => {
    expect(authHintFromChallenge('Bearer realm="orders"')).toEqual({
      type: "bearer",
    });
    expect(authHintFromChallenge("bearer")).toEqual({ type: "bearer" });
    expect(authHintFromChallenge('Basic realm="x"')).toBeUndefined();
    expect(authHintFromChallenge("")).toBeUndefined();
    expect(authHintFromChallenge(null)).toBeUndefined();
  });

  it("names the header to pass when the manifest says", () => {
    expect(credentialsMessage(401, undefined, [])).toBe(
      "endpoint requires credentials; pass --header (got 401)",
    );
    expect(credentialsMessage(401, { type: "bearer" }, [])).toContain(
      '"Authorization: Bearer <token>"',
    );
    expect(
      credentialsMessage(403, { type: "apiKey", header: "X-Key" }, [
        { name: "X-Key", value: SECRET },
      ]),
    ).toBe(
      'endpoint requires credentials; pass --header (this endpoint expects --header "X-Key: <key>"); sent X-Key but got 403',
    );
  });

  it("rewrites only 401/403 failures", () => {
    const report: ConformanceReport = {
      checks: [
        {
          id: "responds",
          description: "d",
          status: "fail",
          detail: "401 Unauthorized",
        },
        { id: "paging", description: "d", status: "fail", detail: "500 Boom" },
        { id: "size", description: "d", status: "pass" },
      ],
      passed: 1,
      failed: 2,
      skipped: 0,
      ok: false,
    };
    const out = explainAuthFailures(report, undefined, []);
    expect(out.checks[0]!.detail).toContain("endpoint requires credentials");
    expect(out.checks[1]!.detail).toBe("500 Boom");
    expect(out.checks[2]).toEqual(report.checks[2]);
  });
});

describe("formatting", () => {
  const report: CliReport = {
    manifestUrl: "https://x.dev/api/schema",
    dataUrl: "https://x.dev/api",
    headers: ["X-Api-Key"],
    encoding: "json",
    manifestWarnings: ["dropped column `bad`"],
    checks: [
      { id: "manifest", description: "returns the manifest", status: "pass" },
      {
        id: "response-shape",
        description: "response matches the list contract",
        status: "fail",
        detail: "1 contract error(s)",
        issues: [
          {
            path: "data",
            message: "`data` must be an array",
            severity: "error",
          },
        ],
      },
      {
        id: "facets",
        description: "facets",
        status: "skip",
        detail: "not declared",
      },
    ],
    passed: 1,
    failed: 1,
    skipped: 1,
    ok: false,
    exitCode: EXIT.failed,
  };

  it("prints one line per check with the reason", () => {
    const text = formatHuman(report);
    expect(text).toContain("PASS  manifest: returns the manifest\n");
    expect(text).toContain(
      "FAIL  response-shape: response matches the list contract — 1 contract error(s)",
    );
    expect(text).toContain("error: data: `data` must be an array");
    expect(text).toContain("SKIP  facets: facets — not declared");
    expect(text).toContain("headers:  X-Api-Key (values hidden)");
    expect(text).toContain("manifest warning: dropped column `bad`");
    expect(text.trimEnd().endsWith("1 passed, 1 failed, 1 skipped")).toBe(true);
  });

  it("prints JSON that round-trips", () => {
    expect(JSON.parse(formatJson(report))).toEqual(report);
  });
});

describe("main: usage", () => {
  function capture() {
    const out: string[] = [];
    const err: string[] = [];
    return {
      io: {
        stdout: (t: string) => out.push(t),
        stderr: (t: string) => err.push(t),
      },
      out,
      err,
    };
  }

  it("exits 2 on a usage error, printing usage to stderr", async () => {
    const { io, out, err } = capture();
    expect(await main(["--nope"], io)).toBe(EXIT.usage);
    expect(out).toEqual([]);
    expect(err.join("")).toContain("Usage: conformance");
  });

  it("exits 0 for --help", async () => {
    const { io, out } = capture();
    expect(await main(["--help"], io)).toBe(EXIT.ok);
    expect(out.join("")).toContain("Usage: conformance");
  });
});

// ── End to end, against a real HTTP server ──────────────────────────────────

const schema = createTableSchema({
  uuid: col.string().label("ID"),
  level: col.enum(["error", "info"]).label("Level").filterable("checkbox"),
  date: col.timestamp().label("Date"),
});

const goodManifest = createTableManifest({
  schema,
  primaryKey: "uuid",
  capabilities: { facets: true, totalRowCount: true },
});

/** 23 rows, newest first, paged by an offset cursor. */
const ROWS = Array.from({ length: 23 }, (_, i) => ({
  uuid: `row-${i}`,
  level: i % 3 === 0 ? "error" : "info",
  date: new Date(Date.UTC(2026, 0, 1) - i * 60_000).toISOString(),
}));

function page(params: URLSearchParams) {
  const size = Number(params.get("size") ?? 10);
  const offset = Number(params.get("cursor") ?? 0);
  const data = ROWS.slice(offset, offset + size);
  return {
    data,
    meta: {
      totalRowCount: ROWS.length,
      filterRowCount: ROWS.length,
      facets: {
        level: {
          rows: [
            { value: "error", total: 8 },
            { value: "info", total: 15 },
          ],
          total: 23,
        },
      },
    },
    nextCursor: offset + size < ROWS.length ? offset + size : null,
    prevCursor: null,
  };
}

let server: Server;
let origin: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };

    switch (url.pathname) {
      // Conforming, plain JSON — what a Go or Python server would send.
      case "/good/schema":
        return send(200, goodManifest);
      case "/good":
        return send(200, page(url.searchParams));

      // Conforming, SuperJSON — what the bundled handlers send.
      case "/superjson/schema":
        return send(200, goodManifest);
      case "/superjson":
        return send(200, SuperJSON.serialize(page(url.searchParams)));

      // SuperJSON as the bundled routes really send it: a JSON string.
      case "/superjson-string/schema":
        return send(200, goodManifest);
      case "/superjson-string":
        return send(200, SuperJSON.stringify(page(url.searchParams)));

      // Declares `totalRowCount`, never sends it.
      case "/nocounts/schema":
        return send(200, goodManifest);
      case "/nocounts": {
        const body = page(url.searchParams);
        const { totalRowCount: _, ...meta } = body.meta;
        return send(200, { ...body, meta });
      }

      // A first page with a cursor, then `null`.
      case "/nullpage/schema":
        return send(200, goodManifest);
      case "/nullpage":
        return send(
          200,
          url.searchParams.has("cursor") ? null : page(url.searchParams),
        );

      // The manifest itself is behind a bearer token.
      case "/private/schema":
        res.writeHead(401, {
          "content-type": "application/json",
          "www-authenticate": 'Bearer realm="orders"',
        });
        return res.end(JSON.stringify({ error: "unauthorized" }));

      // Never answers: the manifest, or the rows behind a good manifest.
      case "/hang/schema":
        return;
      case "/slow-rows/schema":
        return send(200, goodManifest);
      case "/slow-rows":
        return;

      // Claims facets it does not send, ignores `size` and `cursor`.
      case "/bad/schema":
        return send(200, goodManifest);
      case "/bad":
        return send(200, {
          data: ROWS,
          meta: { totalRowCount: 23 },
          nextCursor: 10,
          prevCursor: null,
        });

      // Public manifest, key-protected rows.
      case "/locked/schema":
        return send(200, {
          ...goodManifest,
          auth: { type: "apiKey", header: "X-Api-Key" },
        });
      case "/locked":
        if (req.headers["x-api-key"] !== SECRET) {
          return send(401, { error: "unauthorized" });
        }
        return send(200, page(url.searchParams));

      case "/broken/schema":
        return send(200, { version: 1, schema: { columns: [] } });

      default:
        return send(404, { error: "not found" });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  // The /hang routes leave sockets open; close them so `close` can finish.
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function run(argv: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, {
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

function statusOf(report: CliReport, id: string) {
  return report.checks.find((c) => c.id === id)?.status;
}

describe("main: end to end", () => {
  it("passes a conforming plain-JSON endpoint with exit 0", async () => {
    const { code, out } = await run([`${origin}/good/schema`]);
    expect(code, out).toBe(EXIT.ok);
    expect(out).toContain(`data:     ${origin}/good`);
    expect(out).toContain("encoding: json");
    expect(out).toContain("PASS  paging:");
    expect(out).not.toContain("FAIL");
  });

  it("passes a conforming SuperJSON endpoint", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/superjson/schema`,
      headers: [],
      json: false,
    });
    expect(report.ok, formatHuman(report)).toBe(true);
    expect(report.encoding).toBe("superjson");
  });

  it("passes the SuperJSON string the bundled routes send", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/superjson-string/schema`,
      headers: [],
      json: false,
    });
    expect(report.ok, formatHuman(report)).toBe(true);
    expect(report.encoding).toBe("superjson");
  });

  it("fails an endpoint that omits a row count its manifest declares", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/nocounts/schema`,
      headers: [],
      json: false,
    });
    expect(report.exitCode).toBe(EXIT.failed);
    expect(report.checks.find((c) => c.id === "row-counts")).toMatchObject({
      status: "fail",
      detail: "declared but not sent as a number: meta.totalRowCount",
    });
  });

  it("fails a second page of `null` as a check, not a throw", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/nullpage/schema`,
      headers: [],
      json: false,
    });
    expect(report.exitCode).toBe(EXIT.failed);
    expect(statusOf(report, "paging")).toBe("fail");
    expect(statusOf(report, "unknown-param")).toBe("pass");
  });

  it("turns anything the suite throws into a failed report", async () => {
    // A body whose fields throw when read gets past the parser (it only asks
    // `in` and reads keys) and into the suite's own code.
    const hostile = new Proxy(
      {},
      {
        has: () => false,
        ownKeys: () => [],
        get: (_, key) => {
          // Promise resolution looks for `then`; let that through.
          if (key === "then") return undefined;
          throw new Error(`hostile body ${SECRET}`);
        },
      },
    );
    const doFetch = (async (input: RequestInfo | URL) =>
      String(input).endsWith("/schema")
        ? Response.json(goodManifest)
        : ({
            ok: true,
            status: 200,
            json: async () => hostile,
          } as unknown as Response)) as typeof fetch;

    const report = await runConformanceCli(
      {
        manifestUrl: `${origin}/good/schema`,
        headers: [{ name: "X-Key", value: SECRET }],
        json: false,
      },
      doFetch,
    );
    expect(report.exitCode).toBe(EXIT.failed);
    expect(report.checks.at(-1)).toMatchObject({
      id: "suite",
      status: "fail",
      detail: "the suite threw: hostile body <hidden>",
    });
    expect(formatJson(report)).not.toContain(SECRET);
  });

  it("blanks header values out of a failed request's message", async () => {
    const doFetch = (async (input: RequestInfo | URL) => {
      if (String(input).endsWith("/schema")) return Response.json(goodManifest);
      throw new Error(`proxy refused X-Key=${SECRET}`);
    }) as typeof fetch;
    const report = await runConformanceCli(
      {
        manifestUrl: `${origin}/good/schema`,
        headers: [{ name: "X-Key", value: SECRET }],
        json: false,
      },
      doFetch,
    );
    expect(report.checks.find((c) => c.id === "responds")?.detail).toBe(
      "proxy refused X-Key=<hidden>",
    );
    expect(formatJson(report)).not.toContain(SECRET);
  });

  it("keeps a short header value from garbling the report", async () => {
    // "1" is no secret; masking it turned "got 401" into "got 40<hidden>".
    const report = await runConformanceCli({
      manifestUrl: `${origin}/locked/schema`,
      headers: [{ name: "X-Api-Key", value: "1" }],
      json: false,
    });
    const detail = report.checks.find((c) => c.id === "responds")?.detail;
    expect(detail).toContain("got 401");
    expect(formatJson(report)).not.toContain("<hidden>");
  });

  it("times out a manifest that never answers, as a failed check", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/hang/schema`,
      headers: [],
      json: false,
      timeoutMs: 200,
    });
    expect(report.exitCode).toBe(EXIT.failed);
    expect(report.checks).toEqual([
      {
        id: "manifest",
        description: "returns the manifest as JSON",
        status: "fail",
        detail: "no response within 0.2s",
      },
    ]);
  });

  it("times out row requests that never answer, as a failed check", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/slow-rows/schema`,
      headers: [],
      json: false,
      timeoutMs: 200,
    });
    expect(report.exitCode).toBe(EXIT.failed);
    expect(report.checks.find((c) => c.id === "responds")).toMatchObject({
      status: "fail",
      detail: "no response within 0.2s",
    });
  });

  it("reports a 401 manifest with a Bearer challenge as needing a token", async () => {
    const { code, out } = await run([`${origin}/private/schema`]);
    expect(code).toBe(EXIT.failed);
    expect(out).toContain(
      'FAIL  manifest: returns the manifest as JSON — endpoint requires credentials; pass --header (this endpoint expects --header "Authorization: Bearer <token>") (got 401)',
    );
    // Nothing past the manifest is probed without it.
    expect(out).not.toContain("responds");

    const sent = await run([
      `${origin}/private/schema`,
      "--header",
      `Authorization: Bearer ${SECRET}`,
    ]);
    expect(sent.out).toContain("sent Authorization but got 401");
    expect(sent.out).not.toContain(SECRET);
  });

  it("fails a non-conforming endpoint with exit 1 and says why", async () => {
    const { code, out } = await run([`${origin}/bad/schema`, "--json"]);
    expect(code).toBe(EXIT.failed);
    const report = JSON.parse(out) as CliReport;
    expect(report.ok).toBe(false);
    expect(report.exitCode).toBe(EXIT.failed);
    expect(statusOf(report, "manifest-valid")).toBe("pass");
    expect(statusOf(report, "size")).toBe("fail");
    expect(statusOf(report, "facets")).toBe("fail");
    expect(statusOf(report, "paging")).toBe("fail");
  });

  it("reports a 401 as needing credentials, naming the manifest's header", async () => {
    const { code, out } = await run([`${origin}/locked/schema`]);
    expect(code).toBe(EXIT.failed);
    expect(out).toContain(
      'FAIL  responds: returns a 2xx for an unfiltered request — endpoint requires credentials; pass --header (this endpoint expects --header "X-Api-Key: <key>")',
    );
  });

  it("sends --header on every request and never prints its value", async () => {
    const { code, out } = await run([
      `${origin}/locked/schema`,
      "--header",
      `X-Api-Key: ${SECRET}`,
    ]);
    expect(code, out).toBe(EXIT.ok);
    expect(out).toContain("X-Api-Key (values hidden)");
    expect(out).not.toContain(SECRET);

    const json = await run([
      `${origin}/locked/schema`,
      `--header=X-Api-Key: ${SECRET}`,
      "--json",
    ]);
    expect(json.out).not.toContain(SECRET);
  });

  it("fails an invalid manifest without probing the data endpoint", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/broken/schema`,
      headers: [],
      json: false,
    });
    expect(report.exitCode).toBe(EXIT.failed);
    expect(report.checks.map((c) => [c.id, c.status])).toEqual([
      ["manifest", "pass"],
      ["manifest-valid", "fail"],
    ]);
  });

  it("fails a missing manifest and an unreachable host", async () => {
    const missing = await runConformanceCli({
      manifestUrl: `${origin}/nope/schema`,
      headers: [],
      json: false,
    });
    expect(missing.checks[0]).toMatchObject({
      id: "manifest",
      status: "fail",
      detail: "404 Not Found",
    });

    const unreachable = await run(["http://127.0.0.1:1/schema"]);
    expect(unreachable.code).toBe(EXIT.failed);
    expect(unreachable.out).toContain("FAIL  manifest:");
  });

  it("honours --data-url", async () => {
    const report = await runConformanceCli({
      manifestUrl: `${origin}/bad/schema`,
      dataUrl: "/good",
      headers: [],
      json: false,
    });
    expect(report.dataUrl).toBe(`${origin}/good`);
    expect(report.ok, formatHuman(report)).toBe(true);
  });
});
