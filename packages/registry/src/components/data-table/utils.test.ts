import {
  ARRAY_DELIMITER,
  RANGE_DELIMITER,
  SLIDER_DELIMITER,
} from "@dtf/registry/lib/delimiters";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DataTableFilterField } from "./types";
import {
  canLoadMore,
  columnSizeStyle,
  DEFAULT_VIRTUAL_ROW_HEIGHT,
  deserialize,
  getVirtualRowEstimate,
  getVirtualSpacerHeights,
  measureVirtualRow,
  serializeColumnFilters,
} from "./utils";

// ── deserialize ──────────────────────────────────────────────────────────────

describe("deserialize", () => {
  const schema = z.object({
    q: z.string(),
    page: z.coerce.number(),
  });

  const parse = deserialize(schema);

  it("parses a well-formed 'key:value key2:value2' string", () => {
    const result = parse("q:hello page:2");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ q: "hello", page: 2 });
    }
  });

  it("parses a single key:value pair", () => {
    // page is missing — zod requires both, so this should fail
    const result = parse("q:world");
    expect(result.success).toBe(false);
  });

  it("returns success for an empty string when all fields are optional", () => {
    const optSchema = z.object({
      q: z.string().optional(),
      page: z.coerce.number().optional(),
    });
    const optParse = deserialize(optSchema);
    const result = optParse("");
    expect(result.success).toBe(true);
  });

  it("ignores tokens that have no colon separator", () => {
    // "nocolon" has no ':' and is skipped; the rest is valid
    const result = parse("nocolon q:hello page:1");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ q: "hello", page: 1 });
    }
  });

  it("ignores tokens with an empty name (leading colon)", () => {
    // ':value' splits into ['', 'value'] — empty name is skipped
    const result = parse(":orphan q:search page:1");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.q).toBe("search");
    }
  });

  it("ignores tokens with an empty value (trailing colon)", () => {
    // 'name:' splits into ['name', ''] — empty value is skipped
    const result = parse("q:hello q2: page:3");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.q).toBe("hello");
    }
  });

  it("trims leading and trailing whitespace from the input", () => {
    const result = parse("  q:hello page:1  ");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.q).toBe("hello");
    }
  });

  it("returns a failure when schema validation fails", () => {
    // 'page' cannot be coerced from a non-numeric string
    const strictSchema = z.object({ count: z.number() });
    const strictParse = deserialize(strictSchema);
    const result = strictParse("count:notanumber");
    expect(result.success).toBe(false);
  });

  it("keeps colons inside the value (splits on the first colon only)", () => {
    // Regression: `split(":")` truncated "url:https://example.com" to "https"
    const urlSchema = z.object({ url: z.string() });
    const urlParse = deserialize(urlSchema);
    const result = urlParse("url:https://example.com/path");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.url).toBe("https://example.com/path");
    }
  });

  it("keeps colons in a timestamp value", () => {
    const timeSchema = z.object({ time: z.string() });
    const timeParse = deserialize(timeSchema);
    const result = timeParse("time:12:30:45");
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.time).toBe("12:30:45");
    }
  });

  it("round-trips a colon-bearing value through serialize → deserialize", () => {
    const serialized = serializeColumnFilters(
      [{ id: "host", value: "https://example.com" }],
      [
        { label: "Host", value: "host", type: "input" },
      ] as DataTableFilterField<{
        host: string;
      }>[],
    );
    const hostSchema = z.object({ host: z.string() });
    const result = deserialize(hostSchema)(serialized);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.host).toBe("https://example.com");
    }
  });

  it("passes the parsed object through zod schema validation", () => {
    // The zod schema should reject extra keys if strict mode is used
    const strictSchema = z.object({ q: z.string() }).strict();
    const strictParse = deserialize(strictSchema);
    const result = strictParse("q:hello extra:field");
    expect(result.success).toBe(false);
  });
});

// ── serializeColumnFilters ────────────────────────────────────────────────────

type Row = {
  status: number;
  level: string;
  date: Date;
  host: string;
  latency: number;
};

const filterFields: DataTableFilterField<Row>[] = [
  { label: "Status", value: "status", type: "checkbox" },
  { label: "Level", value: "level", type: "checkbox" },
  { label: "Date", value: "date", type: "timerange" },
  { label: "Host", value: "host", type: "input" },
  { label: "Latency", value: "latency", type: "slider", min: 0, max: 5000 },
];

describe("serializeColumnFilters", () => {
  it("returns an empty string when columnFilters is empty", () => {
    expect(serializeColumnFilters([], filterFields)).toBe("");
  });

  it("serializes a plain (non-array) filter value", () => {
    const result = serializeColumnFilters(
      [{ id: "host", value: "example.com" }],
      filterFields,
    );
    expect(result).toBe("host:example.com ");
  });

  it("serializes a checkbox array filter with ARRAY_DELIMITER", () => {
    const result = serializeColumnFilters(
      [{ id: "level", value: ["error", "warn"] }],
      filterFields,
    );
    expect(result).toBe(`level:error${ARRAY_DELIMITER}warn `);
  });

  it("serializes a slider array filter with SLIDER_DELIMITER", () => {
    const result = serializeColumnFilters(
      [{ id: "latency", value: [0, 500] }],
      filterFields,
    );
    expect(result).toBe(`latency:0${SLIDER_DELIMITER}500 `);
  });

  it("serializes a timerange array filter with RANGE_DELIMITER", () => {
    const result = serializeColumnFilters(
      [{ id: "date", value: ["2024-01-01", "2024-01-31"] }],
      filterFields,
    );
    expect(result).toBe(`date:2024-01-01${RANGE_DELIMITER}2024-01-31 `);
  });

  it("skips a filter whose field has commandDisabled: true", () => {
    const fields: DataTableFilterField<Row>[] = [
      { label: "Host", value: "host", type: "input", commandDisabled: true },
    ];
    const result = serializeColumnFilters(
      [{ id: "host", value: "example.com" }],
      fields,
    );
    expect(result).toBe("");
  });

  it("skips a filter not found in filterFields (defaults to commandDisabled)", () => {
    const result = serializeColumnFilters(
      [{ id: "unknown" as keyof Row, value: "foo" }],
      filterFields,
    );
    expect(result).toBe("");
  });

  it("serializes multiple filters concatenated with trailing spaces", () => {
    const result = serializeColumnFilters(
      [
        { id: "host", value: "example.com" },
        { id: "level", value: ["error"] },
      ],
      filterFields,
    );
    expect(result).toBe(`host:example.com level:error `);
  });

  it("skips commandDisabled filters but includes enabled ones in the same call", () => {
    const fields: DataTableFilterField<Row>[] = [
      { label: "Host", value: "host", type: "input", commandDisabled: true },
      { label: "Level", value: "level", type: "checkbox" },
    ];
    const result = serializeColumnFilters(
      [
        { id: "host", value: "example.com" },
        { id: "level", value: ["error"] },
      ],
      fields,
    );
    expect(result).toBe(`level:error `);
  });

  it("returns an empty string when filterFields is undefined (all skipped)", () => {
    // No field found → commandDisabled defaults to true → all skipped
    const result = serializeColumnFilters(
      [{ id: "host", value: "example.com" }],
      undefined,
    );
    expect(result).toBe("");
  });

  it("serializes a status checkbox array filter with ARRAY_DELIMITER", () => {
    const result = serializeColumnFilters(
      [{ id: "status", value: [200, 404] }],
      filterFields,
    );
    expect(result).toBe(`status:200${ARRAY_DELIMITER}404 `);
  });
});

// ── canLoadMore ──────────────────────────────────────────────────────────────

describe("canLoadMore", () => {
  it("is false once every matching row has been fetched", () => {
    // The case that showed the bug: 66 rows match, page 1 returned 42 and page
    // 2 the remaining 24. The API still hands back a non-null `nextCursor`
    // (it only nulls on an empty page), so `hasNextPage` is still true — but
    // there is demonstrably nothing left to fetch.
    expect(
      canLoadMore({ hasNextPage: true, filterRows: 66, totalRowsFetched: 66 }),
    ).toBe(false);
  });

  it("is true while rows are still outstanding", () => {
    expect(
      canLoadMore({ hasNextPage: true, filterRows: 66, totalRowsFetched: 42 }),
    ).toBe(true);
  });

  it("is false whenever the query itself reports no next page", () => {
    expect(
      canLoadMore({ hasNextPage: false, filterRows: 66, totalRowsFetched: 42 }),
    ).toBe(false);
    expect(canLoadMore({})).toBe(false);
  });

  it("guards against overshooting the reported count", () => {
    // Page boundaries extend past `size` to keep same-timestamp rows together,
    // so the fetched total can exceed `filterRows` slightly.
    expect(
      canLoadMore({ hasNextPage: true, filterRows: 66, totalRowsFetched: 68 }),
    ).toBe(false);
  });

  it("falls back to hasNextPage when the server count is unavailable", () => {
    // Consumers that never pass `filterRows` keep the previous behaviour
    // rather than losing the button entirely.
    expect(canLoadMore({ hasNextPage: true, totalRowsFetched: 42 })).toBe(true);
    expect(canLoadMore({ hasNextPage: true, filterRows: 66 })).toBe(true);
  });
});

// ── columnSizeStyle ──────────────────────────────────────────────────────────
//
// `columnDef` is what TanStack hands back after merging its defaults, so the
// stubs below carry those defaults the way a real column would.

const TANSTACK_DEFAULTS = { minSize: 20, maxSize: Number.MAX_SAFE_INTEGER };

function column(
  def: { minSize?: number; maxSize?: number },
  canResize = false,
) {
  return {
    getCanResize: () => canResize,
    columnDef: { ...TANSTACK_DEFAULTS, ...def },
  };
}

describe("columnSizeStyle", () => {
  const w = "var(--col-x-size)";

  it("locks width, min and max for a sized column", () => {
    expect(
      columnSizeStyle(
        column({ minSize: 37, maxSize: 37 }),
        "--col-x-size",
        "max",
      ),
    ).toEqual({
      width: w,
      minWidth: w,
      maxWidth: w,
    });
  });

  it("only sets a floor for a column with minSize but no maxSize", () => {
    expect(
      columnSizeStyle(column({ minSize: 200 }), "--col-x-size", "max"),
    ).toEqual({
      minWidth: w,
    });
  });

  it("leaves an unsized column free to flex, despite TanStack's merged defaults", () => {
    // Regression: the merged `maxSize: MAX_SAFE_INTEGER` used to read as
    // "locked", so every column got a fixed width and the table spread its
    // surplus over all of them instead of the one flex column.
    expect(columnSizeStyle(column({}), "--col-x-size", "max")).toBeUndefined();
  });

  it("tracks the measured size for a resizable column, clamped per side", () => {
    expect(
      columnSizeStyle(
        column({ minSize: 37, maxSize: 37 }, true),
        "--col-x-size",
        "min",
      ),
    ).toEqual({
      width: w,
      minWidth: w,
    });
    expect(
      columnSizeStyle(
        column({ minSize: 37, maxSize: 37 }, true),
        "--col-x-size",
        "max",
      ),
    ).toEqual({
      width: w,
      maxWidth: w,
    });
  });
});

describe("getVirtualRowEstimate", () => {
  it("uses the caller's estimate when it is a positive height", () => {
    expect(getVirtualRowEstimate(48)).toBe(48);
  });

  it("falls back to the default row height when unset or unusable", () => {
    // A zero, negative or NaN estimate would collapse the spacer rows and
    // make the unmounted rows unreachable by scrolling.
    expect(getVirtualRowEstimate()).toBe(DEFAULT_VIRTUAL_ROW_HEIGHT);
    expect(getVirtualRowEstimate(0)).toBe(DEFAULT_VIRTUAL_ROW_HEIGHT);
    expect(getVirtualRowEstimate(-10)).toBe(DEFAULT_VIRTUAL_ROW_HEIGHT);
    expect(getVirtualRowEstimate(Number.NaN)).toBe(DEFAULT_VIRTUAL_ROW_HEIGHT);
    expect(getVirtualRowEstimate(Number.POSITIVE_INFINITY)).toBe(
      DEFAULT_VIRTUAL_ROW_HEIGHT,
    );
  });
});

describe("getVirtualSpacerHeights", () => {
  it("stands in for the rows above and below the mounted window", () => {
    // 100 rows of 37px, window covering rows 40 to 59.
    expect(
      getVirtualSpacerHeights({
        virtualItems: [
          { start: 40 * 37, end: 41 * 37 },
          { start: 59 * 37, end: 60 * 37 },
        ],
        totalSize: 100 * 37,
      }),
    ).toEqual({ top: 40 * 37, bottom: 40 * 37 });
  });

  it("does not count the sticky header twice in the top spacer", () => {
    // The virtualizer offsets every item by the scroll margin, but the
    // header already occupies that space in the table flow.
    expect(
      getVirtualSpacerHeights({
        virtualItems: [{ start: 41 + 40 * 37, end: 41 + 41 * 37 }],
        // `getTotalSize()` leaves the scroll margin out.
        totalSize: 100 * 37,
        scrollMargin: 41,
      }),
    ).toEqual({ top: 40 * 37, bottom: 59 * 37 });
  });

  it("keeps the full height below the window with a scroll margin", () => {
    // Regression: the bottom spacer was short by the header height until the
    // last row entered the window. 100 rows of 37px under a 41px header,
    // window ending at row 59.
    expect(
      getVirtualSpacerHeights({
        virtualItems: [
          { start: 41 + 40 * 37, end: 41 + 41 * 37 },
          { start: 41 + 59 * 37, end: 41 + 60 * 37 },
        ],
        totalSize: 100 * 37,
        scrollMargin: 41,
      }).bottom,
    ).toBe(40 * 37);
  });

  it("is zero at both ends when the window covers every row", () => {
    expect(
      getVirtualSpacerHeights({
        virtualItems: [
          { start: 0, end: 37 },
          { start: 9 * 37, end: 10 * 37 },
        ],
        totalSize: 10 * 37,
      }),
    ).toEqual({ top: 0, bottom: 0 });
  });

  it("is zero when nothing is mounted", () => {
    expect(getVirtualSpacerHeights({ virtualItems: [], totalSize: 0 })).toEqual(
      { top: 0, bottom: 0 },
    );
  });

  it("never goes negative when measurements shrink the total", () => {
    expect(
      getVirtualSpacerHeights({
        virtualItems: [{ start: 10, end: 450 }],
        totalSize: 370,
        scrollMargin: 41,
      }),
    ).toEqual({ top: 0, bottom: 0 });
  });
});

describe("measureVirtualRow", () => {
  type Fake = Parameters<typeof measureVirtualRow>[0];
  const element = (
    height: number,
    attributes: string[] = [],
    previousElementSibling: Fake | null = null,
  ): Fake => ({
    getBoundingClientRect: () => ({ height }),
    hasAttribute: (name) => attributes.includes(name),
    previousElementSibling,
  });

  it("is the row's own height when a data row or nothing precedes it", () => {
    expect(measureVirtualRow(element(37, ["data-index"]))).toBe(37);
    expect(
      measureVirtualRow(
        element(37, ["data-index"], element(50, ["data-index"])),
      ),
    ).toBe(37);
  });

  it("does not count the top spacer", () => {
    expect(
      measureVirtualRow(
        element(37, ["data-index"], element(1480, ["data-virtual-spacer"])),
      ),
    ).toBe(37);
  });

  it("folds a live marker in front of the row into its height", () => {
    const previousRow = element(37, ["data-index"]);
    const marker = element(38, [], previousRow);
    expect(measureVirtualRow(element(37, ["data-index"], marker))).toBe(75);
  });
});
