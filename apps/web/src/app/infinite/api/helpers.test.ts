import { describe, expect, it } from "vitest";
import type { ColumnSchema } from "../schema";
import { evaluateInterval, groupChartData, sortData } from "./helpers";

// Filtering is no longer tested here: `filterData` is gone, and the semantics
// it used to implement are covered by the conformance corpus in
// `@dtf/registry/lib/filters`, which exercises this route's engine and the SQL
// engine against the same hand-written expectations.
//
// `evaluateInterval` stays because nothing else covers its 13-rung ladder.
// `splitData` and `getFacetsFromData` remain untested — they
// are chart/pagination concerns, not filter semantics. The `groupChartData`
// function is actively tested due to core mathematical bucketing sensitivity.

describe("evaluateInterval", () => {
  function makeDates(minutesApart: number): [Date, Date] {
    const start = new Date("2024-01-15T00:00:00Z");
    const end = new Date(start.getTime() + minutesApart * 60 * 1000);
    return [start, end];
  }

  it("returns 0 for null dates", () => {
    expect(evaluateInterval(null)).toBe(0);
  });

  it("returns 0 for empty array", () => {
    expect(evaluateInterval([])).toBe(0);
  });

  it("returns 0 for more than 3 dates", () => {
    const d = new Date();
    expect(evaluateInterval([d, d, d, d])).toBe(0);
  });

  it("returns 1s interval for < 1 minute apart", () => {
    expect(evaluateInterval(makeDates(0.5))).toBe(1000);
  });

  it("returns 5s interval for 1-5 minutes apart", () => {
    expect(evaluateInterval(makeDates(3))).toBe(5000);
  });

  it("returns 10s interval for 5-10 minutes apart", () => {
    expect(evaluateInterval(makeDates(7))).toBe(10000);
  });

  it("returns 30s interval for 10-30 minutes apart", () => {
    expect(evaluateInterval(makeDates(20))).toBe(30000);
  });

  it("returns 1min interval for 30-60 minutes apart", () => {
    expect(evaluateInterval(makeDates(45))).toBe(60000);
  });

  it("returns 2min interval for 60-120 minutes apart", () => {
    expect(evaluateInterval(makeDates(90))).toBe(120000);
  });

  it("returns default interval for very large time difference", () => {
    expect(evaluateInterval(makeDates(100000))).toBe(46080000);
  });

  it("handles dates in reverse order (uses absolute difference)", () => {
    const [start, end] = makeDates(45);
    // Reverse the order
    expect(evaluateInterval([end, start])).toBe(60000);
  });
});

describe("groupChartData", () => {
  const makeRow = (time: number, level: string = "success"): ColumnSchema => {
    return { date: new Date(time), level } as unknown as ColumnSchema;
  };

  it("returns empty array for empty data and null dates", () => {
    expect(groupChartData([], null)).toEqual([]);
  });

  it("handles a single data point correctly within intervals", () => {
    const start = new Date(1000);
    const end = new Date(11000);
    const row = makeRow(1000, "error");

    const result = groupChartData([row], [start, end]);
    // interval will evaluate to 1000ms based on 10s difference
    expect(result[0].error).toBe(1);
    expect(result[0].success).toBe(0);
    expect(result[0].timestamp).toBe(1000);
  });

  it("bucket boundaries align perfectly with interval segmentation", () => {
    // 3000ms duration with < 1min rules = 1000ms interval (3 steps).
    const start = new Date(1000);
    const end = new Date(4000);

    const rows = [
      makeRow(1000, "success"), // EXACT start edge -> bucket 0
      makeRow(1999, "warning"), // Before edge      -> bucket 0
      makeRow(2000, "error"), // EXACT next edge  -> bucket 1
      makeRow(3500, "success"), // Mid bucket       -> bucket 2
    ];

    const result = groupChartData(rows, [start, end]);
    expect(result.length).toBe(3);

    expect(result[0].success).toBe(1);
    expect(result[0].warning).toBe(1);
    expect(result[0].error).toBe(0);

    expect(result[1].error).toBe(1);

    expect(result[2].success).toBe(1);
  });

  it("ignores rows falling outside generated buckets but within duration boundaries", () => {
    // Test the unallocated bucket edgecase noted in PR.
    // Start = 1000. End = 3500. duration = 2500.
    // Evaluated interval = 1000ms. steps = Math.floor(2500/1000) = 2.
    // Creates bucket 0 (1000) and bucket 1 (2000) - Stops at 2999!
    const start = new Date(1000);
    const end = new Date(3500);

    const result = groupChartData(
      [
        makeRow(1500, "success"), // falls in bucket 0
        makeRow(3200, "error"), // timeDiff is 2200 (within 2500 duration), but bucket 3 (index 2) does not exist!
      ],
      [start, end],
    );

    expect(result.length).toBe(2);
    expect(result[0].success).toBe(1);
    expect(result[1].error).toBe(0); // The 3200 'error' row maps to undefined bucketIndex 2 and is bypassed
  });
});

describe("sortData", () => {
  const rows = [
    { uuid: "a", status: 200, latency: 30 },
    { uuid: "b", status: 500, latency: 10 },
    { uuid: "c", status: 200, latency: 10 },
    { uuid: "d", status: 500, latency: 30 },
    { uuid: "e", status: 200, latency: 20 },
  ] as unknown as ColumnSchema[];
  const uuids = (data: ColumnSchema[]) => data.map((row) => row.uuid).join("");

  // The comparator a single sort always had, kept as the reference: a
  // single-sort request must return the rows in the order it did before
  // there was a list.
  function before(data: ColumnSchema[], sort: { id: string; desc: boolean }) {
    return data.sort((a, b) => {
      const left = (a as Record<string, unknown>)[sort.id] as number;
      const right = (b as Record<string, unknown>)[sort.id] as number;
      if (sort.desc) return left < right ? 1 : -1;
      return left > right ? 1 : -1;
    });
  }

  it("returns the data as is without a sort", () => {
    expect(uuids(sortData([...rows], null))).toBe("abcde");
    expect(uuids(sortData([...rows], []))).toBe("abcde");
  });

  it.each([
    { id: "status", desc: false },
    { id: "status", desc: true },
    { id: "latency", desc: false },
    { id: "latency", desc: true },
  ])("orders one sort ($id, desc $desc) exactly as before", (sort) => {
    const expected = uuids(before([...rows], sort));
    expect(uuids(sortData([...rows], sort))).toBe(expected);
    expect(uuids(sortData([...rows], [sort]))).toBe(expected);
  });

  // An empty cell sorts below every value: first ascending, last descending.
  // The old single sort read `null` as 0, which says the same for the
  // positive numbers these columns hold, so the order is the one it gave.
  describe("empty cells", () => {
    const sparse = [
      { uuid: "a", latency: 30 },
      { uuid: "b", latency: null },
      { uuid: "c", latency: 10 },
      { uuid: "d", latency: null },
      { uuid: "e", latency: 20 },
    ] as unknown as ColumnSchema[];

    it.each([
      [{ id: "latency", desc: false }, "dbcea"],
      [{ id: "latency", desc: true }, "aecdb"],
    ])("orders %o as before, one sort or a list of one", (sort, expected) => {
      expect(uuids(before([...sparse], sort))).toBe(expected);
      expect(uuids(sortData([...sparse], sort))).toBe(expected);
      expect(uuids(sortData([...sparse], [sort]))).toBe(expected);
    });

    it("puts a missing cell where a null one goes", () => {
      const missing = [
        { uuid: "a", latency: 30 },
        { uuid: "b" },
        { uuid: "c", latency: 10 },
      ] as unknown as ColumnSchema[];
      const asc = { id: "latency", desc: false };
      const desc = { id: "latency", desc: true };
      expect(uuids(sortData([...missing], asc))).toBe("bca");
      expect(uuids(sortData([...missing], desc))).toBe("acb");
    });

    it("lets the next sort decide between two empty cells", () => {
      const sorts = [
        { id: "latency", desc: false },
        { id: "uuid", desc: false },
      ];
      expect(uuids(sortData([...sparse], sorts))).toBe("bdcea");
    });
  });

  it("orders by two sorts, the first being the primary", () => {
    expect(
      uuids(
        sortData(
          [...rows],
          [
            { id: "status", desc: true },
            { id: "latency", desc: false },
          ],
        ),
      ),
    ).toBe("bdcea");
    expect(
      uuids(
        sortData(
          [...rows],
          [
            { id: "latency", desc: false },
            { id: "status", desc: true },
          ],
        ),
      ),
    ).toBe("bceda");
  });

  // Regression: the sort ran in place, so the caller's filtered rows came
  // back reordered and everything read from them afterwards saw the sort.
  it("leaves the rows it was given in their order", () => {
    const input = [...rows];
    const sorted = sortData(input, { id: "latency", desc: false });
    expect(sorted).not.toBe(input);
    expect(uuids(input)).toBe("abcde");
  });

  // Rows every sort leaves tied are answered -1 (see the REMINDER in
  // `sortData`), so where they land is the engine's doing. Pinned here so a
  // change to it is seen: under two sorts on low-cardinality columns most
  // rows tie.
  it("keeps the order of rows that every sort leaves tied", () => {
    const tied = [
      { uuid: "a", status: 200, method: "GET" },
      { uuid: "b", status: 500, method: "GET" },
      { uuid: "c", status: 200, method: "GET" },
      { uuid: "d", status: 200, method: "POST" },
      { uuid: "e", status: 500, method: "GET" },
      { uuid: "f", status: 200, method: "GET" },
    ] as unknown as ColumnSchema[];
    const sorts = [
      { id: "status", desc: false },
      { id: "method", desc: false },
    ];
    const first = uuids(sortData(tied, sorts));
    expect(first).toBe("fcadeb");
    // The same request answers the same order every time.
    expect(uuids(sortData(tied, sorts))).toBe(first);
  });
});
