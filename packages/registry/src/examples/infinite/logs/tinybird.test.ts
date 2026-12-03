import { describe, expect, it } from "vitest";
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
