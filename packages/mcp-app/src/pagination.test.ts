import type { InfiniteQueryResponse } from "@dtf/registry/lib/data-table/create-query-options";
import { describe, expect, it } from "vitest";
import { viewPagination } from "./pagination";

function page(nextCursor: unknown, prevCursor: unknown = null) {
  return {
    data: [],
    meta: {},
    nextCursor,
    prevCursor,
  } as unknown as InfiniteQueryResponse<unknown, unknown>;
}

describe("viewPagination", () => {
  const forward = viewPagination({ backwardPagination: false });
  const both = viewPagination({ backwardPagination: true });

  it("asks for the first page without a cursor", () => {
    const initial = forward.getInitialPageParam({ cursor: "stale" });
    expect(initial).toBeNull();
    expect(forward.applyPageParam({ status: ["a"] }, initial)).toEqual({
      status: ["a"],
    });
    expect(both.applyPageParam({}, both.getInitialPageParam({}))).toEqual({});
  });

  it("sends back any cursor exactly as the server sent it", () => {
    for (const cursor of ["eyJpZCI6MX0=", 40, 1700000000000]) {
      const next = forward.getNextPageParam(page(cursor), null);
      expect(next).toBe(cursor);
      expect(forward.applyPageParam({}, next)).toEqual({ cursor });
    }
  });

  it("adds direction=next for an endpoint that pages both ways", () => {
    const next = both.getNextPageParam(page("token"), null);
    expect(both.applyPageParam({}, next)).toEqual({
      cursor: "token",
      direction: "next",
    });
  });

  it("stops at the last page and never pages backward", () => {
    expect(forward.getNextPageParam(page(null), null)).toBeNull();
    expect(both.getPreviousPageParam(page("a", "b"), "a")).toBeNull();
  });

  it("owns the cursor and direction keys", () => {
    expect(both.pageParamKeys).toEqual(["cursor", "direction"]);
  });
});
