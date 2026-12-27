import {
  ARRAY_DELIMITER,
  LITERAL_PREFIX,
  OPERATOR_PREFIXES,
  RANGE_DELIMITER,
  SLIDER_DELIMITER,
  SORT_DELIMITER,
  SPACE_DELIMITER,
} from "@dtf/registry/lib/delimiters";
import { TABLE_MANIFEST_VERSION } from "@dtf/registry/lib/table-schema/manifest";
import { describe, expect, it } from "vitest";
import {
  ENCODING_CONSTRAINTS,
  FILTER_ENCODING,
  FILTER_OPERATOR_ENCODING,
  isContractValid,
  REQUEST_PARAMS,
  SORT_LIST_ENCODING,
  validateListResponse,
} from "./contract";

/**
 * The list endpoint's wire contract, pinned for manifest spec 0.1.x.
 *
 * The spec version covers the wire contract as well as the manifest: a Go or
 * Python endpoint that implemented 0.1.0 splits on these delimiters and treats
 * these parameter names as reserved. Changing ANY literal below is a breaking
 * spec change: publish a new spec version first (see
 * apps/web/public/schema/README.md), then update this file. Do not "fix" a
 * failure here by editing the expected values alone.
 *
 * Plain literals on purpose, not snapshots: a snapshot is regenerated with one
 * flag, and the point is that this needs a deliberate edit. Prose (the wording
 * of `ENCODING_CONSTRAINTS`) is not pinned: a copy edit is not a spec change.
 */

describe("wire contract (spec 0.1.x)", () => {
  it("is the contract of the current spec line", () => {
    // When the spec moves past 0.1.x, re-read this file against the new spec
    // and rename it, rather than letting it silently cover a new line.
    expect(TABLE_MANIFEST_VERSION.startsWith("0.1.")).toBe(true);
  });

  it("uses these filter operator prefixes (new in 0.1.0)", () => {
    expect(OPERATOR_PREFIXES).toEqual({
      not: "!",
      is: "=",
      isNot: "!=",
      gt: ">",
      gte: ">=",
      lt: "<",
      lte: "<=",
    });
    expect(LITERAL_PREFIX).toBe("~");
    expect(FILTER_OPERATOR_ENCODING).toEqual({
      prefixes: OPERATOR_PREFIXES,
      literal: "~",
    });

    // The examples in the 0.1.0 schema file, rebuilt from the constants.
    const { prefixes } = FILTER_OPERATOR_ENCODING;
    expect(
      `${prefixes.not}${["error", "warn"].join(FILTER_ENCODING.array)}`,
    ).toBe("!error,warn");
    expect(`${prefixes.is}api.example.com`).toBe("=api.example.com");
    expect(`${prefixes.gte}500`).toBe(">=500");
  });

  it("reserves exactly these query parameters", () => {
    expect(REQUEST_PARAMS).toEqual({
      cursor: "cursor",
      direction: "direction",
      size: "size",
      sort: "sort",
      uuid: "uuid",
      live: "live",
    });
  });

  it("uses these delimiters", () => {
    expect(ARRAY_DELIMITER).toBe(",");
    expect(SLIDER_DELIMITER).toBe("-");
    expect(RANGE_DELIMITER).toBe("-");
    expect(SPACE_DELIMITER).toBe("_");
    expect(SORT_DELIMITER).toBe(".");
  });

  it("encodes each filter type as documented", () => {
    expect(FILTER_ENCODING).toEqual({
      array: ",",
      slider: "-",
      range: "-",
      space: "_",
      sort: ".",
    });

    // The examples in docs/06-data-layer.mdx, rebuilt from the constants.
    const checkbox = ["error", "warn"].join(FILTER_ENCODING.array);
    const slider = [100, 3000].join(FILTER_ENCODING.slider);
    const timerange = [1700000000000, 1700003600000].join(
      FILTER_ENCODING.range,
    );
    const sort = ["timing.dns", "desc"].join(FILTER_ENCODING.sort);
    expect(checkbox).toBe("error,warn");
    expect(slider).toBe("100-3000");
    expect(timerange).toBe("1700000000000-1700003600000");
    expect(sort).toBe("timing.dns.desc");
  });

  it("joins the entries of a multi-column sort with the array delimiter", () => {
    expect(SORT_LIST_ENCODING).toEqual({ delimiter: "," });
    const entries = [
      ["latency", "desc"].join(FILTER_ENCODING.sort),
      ["date", "asc"].join(FILTER_ENCODING.sort),
    ];
    expect(entries.join(SORT_LIST_ENCODING.delimiter)).toBe(
      "latency.desc,date.asc",
    );
    // A list of one is the single form.
    expect(entries.slice(0, 1).join(SORT_LIST_ENCODING.delimiter)).toBe(
      "latency.desc",
    );
  });

  it("names its delimiter in each encoding constraint", () => {
    // The wording is prose and may be copy-edited freely; what is pinned is
    // that there is one constraint for the array delimiter (a checkbox value
    // may not contain it) and one for the slider/range delimiter (a bound may
    // not be negative), and that each names its delimiter, quoted.
    //
    // The other two delimiters constrain nothing, so they have no entry: the
    // sort value is split at its last ".", which leaves a dotted column key
    // intact, and the space delimiter is declared in the contract but the
    // client never substitutes it when it encodes a value.
    const delimiters = [
      ...new Set([
        ARRAY_DELIMITER,
        SLIDER_DELIMITER,
        RANGE_DELIMITER,
        SPACE_DELIMITER,
        SORT_DELIMITER,
      ]),
    ];
    const named = ENCODING_CONSTRAINTS.map((constraint) =>
      delimiters.filter((delimiter) =>
        constraint.includes(JSON.stringify(delimiter)),
      ),
    );
    expect(named).toEqual([[ARRAY_DELIMITER], [SLIDER_DELIMITER]]);
    // One constraint covers both slider and timerange bounds because they
    // share a delimiter.
    expect(RANGE_DELIMITER).toBe(SLIDER_DELIMITER);
  });

  it("accepts the documented response shape", () => {
    const response = {
      data: [{ uuid: "a" }],
      meta: {
        totalRowCount: 1,
        filterRowCount: 1,
        chartData: [{ timestamp: 1700000000000, success: 1 }],
        facets: { level: { rows: [{ value: "error", total: 1 }], total: 1 } },
      },
      nextCursor: 1700000000000,
      prevCursor: null,
    };
    expect(
      validateListResponse(response, {
        capabilities: {
          facets: true,
          totalRowCount: true,
          filterRowCount: true,
          chart: true,
          backwardPagination: true,
        },
      }),
    ).toEqual([]);
  });

  it("requires `data` and `meta`, and nothing else, of an endpoint claiming nothing", () => {
    expect(validateListResponse({ data: [], meta: {} })).toEqual([]);
    expect(isContractValid(validateListResponse({ meta: {} }))).toBe(false);
    expect(isContractValid(validateListResponse({ data: [] }))).toBe(false);
  });

  it("accepts number, string and null cursors", () => {
    for (const cursor of [1700000000000, "opaque", null]) {
      expect(
        validateListResponse({
          data: [],
          meta: {},
          nextCursor: cursor,
          prevCursor: cursor,
        }),
      ).toEqual([]);
    }
  });
});
