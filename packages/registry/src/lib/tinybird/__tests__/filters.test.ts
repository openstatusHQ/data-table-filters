import { defineFilters } from "@dtf/registry/lib/filters";
import { col } from "@dtf/registry/lib/table-schema/col";
import { describe, expect, it } from "vitest";
import { buildConditions, buildWhere, opToSql } from "../filters";

describe("opToSql", () => {
  it("compiles each op", () => {
    expect(
      opToSql({ op: "substring", key: "n", value: "Ab" }, "name").sql,
    ).toBe("positionCaseInsensitiveUTF8(`name`, unhex('4162')) > 0");
    expect(opToSql({ op: "equals", key: "p", value: 5 }, "port").sql).toBe(
      "`port` = 5",
    );
    expect(
      opToSql({ op: "oneOf", key: "s", values: [200, 500] }, "status").sql,
    ).toBe("`status` IN (200, 500)");
    expect(
      opToSql({ op: "oneOf", key: "l", values: ["error"] }, "level").sql,
    ).toBe("`level` IN (unhex('6572726f72'))");
    expect(
      opToSql({ op: "overlaps", key: "r", values: ["fra", "ams"] }, "regions")
        .sql,
    ).toBe("hasAny(`regions`, [unhex('667261'), unhex('616d73')])");
    expect(
      opToSql({ op: "numberRange", key: "l", min: 10, max: 20 }, "latency").sql,
    ).toBe("`latency` BETWEEN 10 AND 20");
    // `?latency=Infinity` parses to a number: an open bound, not a crash.
    expect(
      opToSql(
        { op: "numberRange", key: "l", min: 10, max: Infinity },
        "latency",
      ).sql,
    ).toBe("`latency` BETWEEN 10 AND inf");
    expect(
      opToSql(
        { op: "dateRange", key: "d", from: new Date(1000), to: new Date(2000) },
        "date",
      ).sql,
    ).toBe(
      "`date` >= fromUnixTimestamp64Milli(toInt64(1000), 'UTC') AND `date` <= fromUnixTimestamp64Milli(toInt64(2000), 'UTC')",
    );
  });

  it("keeps request values inside their literals", () => {
    const sql = opToSql(
      { op: "oneOf", key: "l", values: ["') OR 1=1 --", "x"] },
      "level",
    ).sql;
    expect(sql).not.toContain("OR 1=1");
    expect(sql).toMatch(/^`level` IN \(unhex\('[0-9a-f]+'\), unhex\('78'\)\)$/);
  });
});

const filters = defineFilters({
  level: col.enum(["error", "info"] as const).filterable("checkbox"),
  latency: col.number().filterable("slider", { min: 0, max: 100 }),
  host: col.string().filterable("input"),
});

describe("buildConditions", () => {
  const mapping = { level: "level", latency: "latency_ms", host: "host" };

  it("plans the request's filters through the mapping", () => {
    const conditions = buildConditions(
      filters,
      { level: ["error"], latency: [10, 20] },
      mapping,
    );
    expect(conditions.map((c) => c.sql)).toEqual([
      "`level` IN (unhex('6572726f72'))",
      "`latency_ms` BETWEEN 10 AND 20",
    ]);
  });

  it("honours only/exclude and skips unmapped keys", () => {
    expect(
      buildConditions(
        filters,
        { level: ["error"], latency: [10, 20] },
        mapping,
        { only: ["latency"] },
      ).map((c) => c.sql),
    ).toEqual(["`latency_ms` BETWEEN 10 AND 20"]);
    expect(buildConditions(filters, { host: "a" }, { level: "level" })).toEqual(
      [],
    );
  });

  it("joins with AND", () => {
    expect(
      buildWhere(filters, { level: ["info"], host: "x" }, mapping)!.sql,
    ).toBe(
      "(`level` IN (unhex('696e666f'))) AND (positionCaseInsensitiveUTF8(`host`, unhex('78')) > 0)",
    );
    expect(buildWhere(filters, {}, mapping)).toBeUndefined();
  });
});
