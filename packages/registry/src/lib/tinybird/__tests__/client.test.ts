import { describe, expect, it, vi } from "vitest";
import { decodeJsonResult, TinybirdError, tinybirdQuery } from "../client";
import { sqlConst } from "../sql";

describe("decodeJsonResult", () => {
  it("turns DateTime columns into Dates and quoted numbers into numbers", () => {
    const rows = decodeJsonResult({
      meta: [
        { name: "at", type: "DateTime64(3)" },
        { name: "maybe", type: "Nullable(DateTime('UTC'))" },
        { name: "n", type: "UInt64" },
        { name: "big", type: "UInt64" },
        { name: "lc", type: "LowCardinality(Nullable(DateTime))" },
        { name: "d", type: "Decimal(10, 2)" },
        { name: "s", type: "String" },
      ],
      data: [
        {
          at: "2024-03-01T00:00:00.123Z",
          maybe: null,
          n: "4294967296",
          big: "18446744073709551615",
          lc: "2024-03-01T00:00:00Z",
          d: "1.50",
          s: "42",
        },
      ],
    });
    expect(rows).toEqual([
      {
        at: new Date("2024-03-01T00:00:00.123Z"),
        maybe: null,
        n: 4294967296,
        // Beyond 2^53 a number would round, so the string is kept.
        big: "18446744073709551615",
        lc: new Date("2024-03-01T00:00:00Z"),
        d: 1.5,
        s: "42",
      },
    ]);
  });

  it("keeps a whole column as strings when any value would round", () => {
    const rows = decodeJsonResult({
      meta: [
        { name: "id", type: "UInt64" },
        { name: "n", type: "UInt64" },
      ],
      data: [
        { id: "7", n: "1" },
        { id: "18446744073709551615", n: "2" },
      ],
    });
    // One column never mixes numbers and strings across rows.
    expect(rows).toEqual([
      { id: "7", n: 1 },
      { id: "18446744073709551615", n: 2 },
    ]);
  });

  it("leaves rows alone when nothing needs decoding", () => {
    const data = [{ s: "a" }];
    expect(
      decodeJsonResult({ meta: [{ name: "s", type: "String" }], data }),
    ).toBe(data);
    expect(decodeJsonResult({})).toEqual([]);
  });
});

function respond(status: number, body: string): typeof fetch {
  return vi.fn(async () => new Response(body, { status })) as typeof fetch;
}

describe("tinybirdQuery", () => {
  it("posts the SQL with the token and JSON settings", async () => {
    const fetchMock = respond(
      200,
      JSON.stringify({ meta: [], data: [{ x: 1 }] }),
    );
    const query = tinybirdQuery({
      baseUrl: "https://api.tinybird.co/",
      token: "secret",
      fetch: fetchMock,
    });
    await expect(query(sqlConst("SELECT 1 AS x"))).resolves.toEqual([{ x: 1 }]);

    const [url, init] = vi.mocked(fetchMock).mock.calls[0]!;
    expect(url).toBe("https://api.tinybird.co/v0/sql");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>).authorization).toBe(
      "Bearer secret",
    );
    expect((init?.body as URLSearchParams).get("q")).toBe(
      "SELECT 1 AS x SETTINGS date_time_output_format='iso' FORMAT JSON",
    );
  });

  it("names a rejected token without passing Tinybird's text on", async () => {
    const query = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      fetch: respond(403, '{"error":"token secret-xyz has no access"}'),
    });
    const error = await query(sqlConst("SELECT 1")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TinybirdError);
    expect((error as TinybirdError).message).toBe(
      "Tinybird rejected the token (HTTP 403).",
    );
    expect((error as TinybirdError).status).toBe(403);
  });

  it("reports a rejected token to onError too, for the server logs", async () => {
    const onError = vi.fn();
    const query = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      fetch: respond(401, '{"error":"invalid token"}'),
      onError,
    });
    await expect(query(sqlConst("SELECT 1"))).rejects.toThrow("HTTP 401");
    expect(onError).toHaveBeenCalledWith({
      status: 401,
      message: "invalid token",
    });
  });

  it("gives up after timeoutMs", async () => {
    const query = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      timeoutMs: 10,
      fetch: ((_url: string, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal!.reason),
          );
        })) as typeof fetch,
    });
    await expect(query(sqlConst("SELECT 1"))).rejects.toThrow(
      "Tinybird did not answer within 10 ms.",
    );
  });

  it("refuses a timeoutMs that is not a positive number", () => {
    for (const timeoutMs of [0, -1, Number.NaN, Infinity]) {
      expect(() =>
        tinybirdQuery({
          baseUrl: "http://localhost:7181",
          token: "t",
          timeoutMs,
        }),
      ).toThrow(TypeError);
    }
  });

  it("hands the server's error to onError and throws a safe message", async () => {
    const onError = vi.fn();
    const query = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      fetch: respond(400, '{"error":"Syntax error near SELECT secret"}'),
      onError,
    });
    const error = await query(sqlConst("SELECT")).catch((e: unknown) => e);
    expect((error as Error).message).toBe("Tinybird answered HTTP 400.");
    expect((error as Error).message).not.toContain("secret");
    expect(onError).toHaveBeenCalledWith({
      status: 400,
      message: "Syntax error near SELECT secret",
    });
  });

  it("passes a non-JSON error body to onError as text", async () => {
    const onError = vi.fn();
    const query = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      fetch: respond(502, "Bad Gateway"),
      onError,
    });
    await expect(query(sqlConst("SELECT 1"))).rejects.toThrow("HTTP 502");
    expect(onError).toHaveBeenCalledWith({
      status: 502,
      message: "Bad Gateway",
    });
  });

  it("reports an unreachable host and a non-JSON answer", async () => {
    const down = tinybirdQuery({
      baseUrl: "http://localhost:1",
      token: "t",
      fetch: vi.fn(async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch,
    });
    await expect(down(sqlConst("SELECT 1"))).rejects.toThrow(
      "Could not reach Tinybird.",
    );

    const html = tinybirdQuery({
      baseUrl: "http://localhost:7181",
      token: "t",
      fetch: respond(200, "<html>"),
    });
    await expect(html(sqlConst("SELECT 1"))).rejects.toThrow(
      "Tinybird did not answer with JSON.",
    );
  });
});
