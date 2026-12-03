import type { PaginationStrategy } from "@dtf/registry/lib/data-table/transport";

/**
 * How the view pages: forward only, sending the server's `nextCursor` back
 * exactly as it came. The view has no live mode, so it never pages backward,
 * and the manifest does not say what a cursor is (a timestamp, an offset, a
 * token), so the view never reads one. An endpoint that pages both ways is
 * also sent `direction=next`, as the conformance check sends it.
 */
export function viewPagination(options: {
  backwardPagination: boolean;
}): PaginationStrategy<string | number | null> {
  return {
    pageParamKeys: ["cursor", "direction"],
    getInitialPageParam: () => null,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? null,
    getPreviousPageParam: () => null,
    applyPageParam: (search, cursor) => {
      if (cursor === null) return search;
      return {
        ...search,
        cursor,
        ...(options.backwardPagination ? { direction: "next" } : {}),
      };
    },
  };
}
