import { describe, expect, it } from "vitest";
import {
  DEFAULT_FACET_LIMIT,
  limitFacets,
  pickColumns,
  UnknownColumnError,
} from "../shape";

function facet(count: number, total = (index: number) => index + 1) {
  return {
    rows: Array.from({ length: count }, (_, index) => ({
      value: `v${index}`,
      total: total(index),
    })),
    total: 1000,
    min: 1,
    max: 99,
  };
}

describe("limitFacets", () => {
  it("leaves a facet within the limit whole, and counts its values", () => {
    const out = limitFacets({ level: facet(3) });
    expect(out.level.rows).toHaveLength(3);
    expect(out.level.distinct).toBe(3);
    expect(out.level.truncated).toBeUndefined();
  });

  it("keeps the most frequent values and says the list was cut", () => {
    const out = limitFacets({ id: facet(50) }, 2);
    expect(out.id.rows).toEqual([
      { value: "v49", total: 50 },
      { value: "v48", total: 49 },
    ]);
    expect(out.id.distinct).toBe(50);
    expect(out.id.truncated).toBe(true);
  });

  it("keeps total, min and max of the whole facet", () => {
    const out = limitFacets({ latency: facet(50) }, 1);
    expect(out.latency).toMatchObject({ total: 1000, min: 1, max: 99 });
  });

  it("keeps source order between values that tie", () => {
    const out = limitFacets({ id: facet(5, () => 1) }, 2);
    expect(out.id.rows.map((row) => row.value)).toEqual(["v0", "v1"]);
  });

  it("cuts to the default limit when none is given", () => {
    const out = limitFacets({ id: facet(DEFAULT_FACET_LIMIT + 5) });
    expect(out.id.rows).toHaveLength(DEFAULT_FACET_LIMIT);
  });

  it("does not reorder the source facet", () => {
    const source = facet(5);
    limitFacets({ id: source }, 2);
    expect(source.rows[0].value).toBe("v0");
  });

  it("answers no facets with none", () => {
    expect(limitFacets(undefined)).toEqual({});
  });
});

describe("pickColumns", () => {
  const rows = [
    { id: 1, level: "error", "timing.dns": 5, nested: { deep: { n: 1 } } },
    { id: 2, level: "info", message: "hi", nested: { deep: { n: 2 } } },
  ];

  it("returns the rows whole without a column list", () => {
    expect(pickColumns(rows, undefined)).toEqual({ rows });
    expect(pickColumns(rows, [])).toEqual({ rows });
  });

  it("keeps only the named columns", () => {
    expect(pickColumns(rows, ["id", "level"])).toEqual({
      rows: [
        { id: 1, level: "error" },
        { id: 2, level: "info" },
      ],
    });
  });

  it("reads a dotted key as a flat key first, then as a path", () => {
    expect(pickColumns(rows, ["timing.dns", "nested.deep.n"]).rows).toEqual([
      { "timing.dns": 5, "nested.deep.n": 1 },
      { "nested.deep.n": 2 },
    ]);
  });

  it("leaves out a column a row does not have", () => {
    expect(pickColumns(rows, ["id", "message"])).toEqual({
      rows: [{ id: 1 }, { id: 2, message: "hi" }],
    });
  });

  // Regression: this was a tool error, which also refused a real column
  // that happened to be empty on the page (`message` on rows without one).
  it("reports a column no returned row has, without refusing the call", () => {
    expect(pickColumns(rows, ["id", "lvl"])).toEqual({
      rows: [{ id: 1 }, { id: 2 }],
      missing: {
        columns: ["lvl"],
        available: ["id", "level", "timing.dns", "nested", "message"],
      },
    });
  });

  it("reports nothing on an empty page: there is no evidence either way", () => {
    expect(pickColumns([], ["lvl"])).toEqual({ rows: [] });
  });

  it("refuses a name outside the known columns, also on an empty page", () => {
    expect(() => pickColumns([], ["lvl"], ["id", "level"])).toThrow(
      UnknownColumnError,
    );
    expect(() => pickColumns([], ["lvl"], ["id", "level"])).toThrow(
      "Unknown column: lvl. Available columns: id, level.",
    );
  });

  it("accepts a known column that no returned row happens to have", () => {
    expect(pickColumns(rows, ["host"], ["id", "host"])).toEqual({
      rows: [{}, {}],
    });
  });

  it("does not read inherited properties", () => {
    expect(pickColumns(rows, ["__proto__"]).missing?.columns).toEqual([
      "__proto__",
    ]);
    expect(pickColumns(rows, ["nested.constructor"]).rows).toEqual([{}, {}]);
  });
});
