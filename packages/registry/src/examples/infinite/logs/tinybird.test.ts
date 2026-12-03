import { afterEach, describe, expect, it, vi } from "vitest";
import { createRows } from "../data";
import { clickhouseDateTime, toEvent } from "./tinybird";

describe("clickhouseDateTime", () => {
  it("writes an instant as UTC with milliseconds", () => {
    expect(clickhouseDateTime(new Date("2024-03-01T12:34:56.789Z"))).toBe(
      "2024-03-01 12:34:56.789",
    );
  });
});

describe("toEvent", () => {
  it("names every column logs.datasource declares, flattening timing.*", () => {
    const row = createRows(Date.UTC(2024, 2, 1))[0]!;
    expect(toEvent(row)).toEqual({
      uuid: row.uuid,
      date: clickhouseDateTime(row.date),
      level: row.level,
      status: row.status,
      method: row.method,
      pathname: row.pathname,
      region: row.region,
      latency: row.latency,
      timing_dns: row["timing.dns"],
      timing_connection: row["timing.connection"],
      timing_tls: row["timing.tls"],
      timing_ttfb: row["timing.ttfb"],
      timing_transfer: row["timing.transfer"],
    });
  });

  it("covers the datasource schema exactly", async () => {
    const { readFileSync } = await import("node:fs");
    const datasource = readFileSync(
      new URL("./logs.datasource", import.meta.url),
      "utf8",
    );
    const columns = [...datasource.matchAll(/^\s+`(\w+)` /gm)].map(
      (match) => match[1],
    );
    const row = createRows(Date.UTC(2024, 2, 1))[0]!;
    expect(Object.keys(toEvent(row)).sort()).toEqual(columns.sort());
  });
});

describe("appendRows", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  // Tinybird Local hands out a new admin token when it restarts, so a
  // rejected token must not stay cached for the rest of `seed --follow`.
  it("reads /tokens again after Tinybird rejects the cached token", async () => {
    vi.stubEnv("TINYBIRD_URL", "http://localhost:7181");
    vi.stubEnv("TINYBIRD_TOKEN", "");
    vi.resetModules();
    const { appendRows: append } = await import("./tinybird");

    const issued = ["old-token", "new-token"];
    const sent: string[] = [];
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.endsWith("/tokens")) {
        return Response.json({ workspace_admin_token: issued.shift() });
      }
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      sent.push(auth);
      return auth === "Bearer old-token"
        ? new Response("expired", { status: 401 })
        : Response.json({ quarantined_rows: 0 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const rows = createRows(Date.UTC(2024, 2, 1)).slice(0, 1);
    await expect(append(rows)).rejects.toThrow(/HTTP 401/);
    await expect(append(rows)).resolves.toBeUndefined();

    expect(sent).toEqual(["Bearer old-token", "Bearer new-token"]);
    expect(
      fetchMock.mock.calls.filter(([url]) => url.endsWith("/tokens")),
    ).toHaveLength(2);
  });
});
