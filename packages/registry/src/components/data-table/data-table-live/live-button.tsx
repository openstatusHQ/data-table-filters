"use client";

import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { Button } from "@dtf/registry/components/ui/button";
import { useHotKey } from "@dtf/registry/hooks/use-hot-key";
import { useFilterActions } from "@dtf/registry/lib/store/hooks/useFilterActions";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import { toSortList } from "@dtf/registry/lib/store/schema/field";
import { cn } from "@dtf/registry/lib/utils";
import type { FetchPreviousPageOptions } from "@tanstack/react-query";
import { CirclePause, CirclePlay } from "lucide-react";
import * as React from "react";

const REFRESH_INTERVAL = 5_000;

interface LiveButtonProps {
  fetchPreviousPage?: (
    options?: FetchPreviousPageOptions | undefined,
  ) => Promise<unknown>;
  /**
   * The timestamp column live mode runs along. Turning live mode on clears its
   * filter, and filtering on it turns live mode off.
   */
  columnId?: string;
}

// The button only touches `live`, `sort` and one timestamp column, whichever
// table it sits in — so the state is read loosely rather than against one
// table's schema.
type LiveState = Record<string, unknown>;

export function LiveButton({
  fetchPreviousPage,
  columnId = "date",
}: LiveButtonProps) {
  const live = useFilterState<LiveState, boolean>((s) => s.live === true);
  const date = useFilterState<LiveState, unknown>((s) => s[columnId]);
  const sort = useFilterState<LiveState, unknown>((s) => s.sort);
  const { setFilters } = useFilterActions<LiveState>();
  const { table } = useDataTable();
  useHotKey(handleClick, "j");
  useLivePolling(live, fetchPreviousPage);

  // Filtering the timestamp column or sorting turns live mode off. Turning
  // live on clears both in the same update, so this does not fire on toggle.
  React.useEffect(() => {
    const hasDate = Array.isArray(date) && date.length > 0;
    // As a list: a `field.multiSort()` without a sort is `[]`, which is
    // truthy and used to switch live mode straight back off.
    const hasSort = toSortList(sort).length > 0;
    const reset = (hasDate || hasSort) && live;
    if (reset) {
      setFilters({ live: undefined });
    }
  }, [date, sort, live, setFilters]);

  function handleClick() {
    setFilters({
      live: !live,
      [columnId]: undefined,
      sort: undefined,
    });
    table.getColumn(columnId)?.setFilterValue(undefined);
    table.resetSorting();
  }

  return (
    <Button
      className={cn(
        "shadow-none",
        live && "border-info text-info hover:text-info",
      )}
      onClick={handleClick}
      variant="outline"
    >
      {live ? (
        <CirclePause className="mr-2 h-4 w-4" />
      ) : (
        <CirclePlay className="mr-2 h-4 w-4" />
      )}
      Live
    </Button>
  );
}

/**
 * While `live` is true, calls `fetchPreviousPage` now and then again
 * `interval` ms after each call settles. A call still in flight when live
 * mode turns off (or the component unmounts) schedules nothing more, and
 * a call that fails is retried at the next interval.
 */
export function useLivePolling(
  live: boolean,
  fetchPreviousPage: LiveButtonProps["fetchPreviousPage"],
  interval = REFRESH_INTERVAL,
) {
  React.useEffect(() => {
    if (!live) return;

    // A poll that is in flight when live mode turns off (or the effect
    // re-runs) must not schedule another one once it resolves.
    let active = true;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    async function fetchData() {
      try {
        await fetchPreviousPage?.();
      } catch {
        // A failed poll (a network blip) must not end live mode: try again
        // at the next interval.
      }
      if (!active) return;
      timeoutId = setTimeout(fetchData, interval);
    }

    fetchData();

    return () => {
      active = false;
      clearTimeout(timeoutId);
    };
  }, [live, fetchPreviousPage, interval]);
}
