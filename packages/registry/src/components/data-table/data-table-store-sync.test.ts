import { describe, expect, it } from "vitest";
import { storeSortValue } from "./data-table-store-sync";

const sorting = [
  { id: "latency", desc: true },
  { id: "date", desc: false },
];

describe("storeSortValue", () => {
  // A `field.sort()` store stands for an endpoint that reads one sort: it
  // must never be handed the second one.
  it("gives a single-sort store the first sort only", () => {
    expect(storeSortValue(sorting, false)).toEqual({
      id: "latency",
      desc: true,
    });
    expect(storeSortValue([sorting[0]!], false)).toBe(sorting[0]);
    expect(storeSortValue([], false)).toBeNull();
    expect(storeSortValue(undefined, false)).toBeNull();
  });

  it("gives a multi-sort store every sort, in order", () => {
    expect(storeSortValue(sorting, true)).toEqual(sorting);
    expect(storeSortValue([], true)).toEqual([]);
    expect(storeSortValue(undefined, true)).toEqual([]);
  });
});
