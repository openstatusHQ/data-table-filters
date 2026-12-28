"use client";

/**
 * DataTableStoreSync - Syncs React Table state to/from BYOS adapter
 *
 * On initial mount: seeds the table's columnFilters from BYOS state (BYOS → Table).
 * This handles the case where URL params are available in BYOS but useState missed
 * them during SSR/hydration (e.g. nuqs reads URL after initial render).
 *
 * After mount: syncs changes from React Table's state (columnFilters, sorting,
 * rowSelection) to the BYOS adapter (Table → BYOS). Filter components update
 * the table directly via column.setFilterValue(), and this component propagates
 * those changes to the BYOS adapter for URL sync (nuqs) or state persistence.
 *
 * And back (BYOS → Table), for a change the table did not make: the browser's
 * back and forward buttons with the nuqs adapter, or anything else that
 * writes to the store. What the table last sent is what tells the two apart.
 */
import { useStoreContext } from "@dtf/registry/lib/store/context";
import { useFilterActions } from "@dtf/registry/lib/store/hooks/useFilterActions";
import { isStateEqual } from "@dtf/registry/lib/store/schema";
import {
  toSortList,
  type SortValue,
} from "@dtf/registry/lib/store/schema/field";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useDataTable } from "./data-table-provider";

/**
 * What the table's sorting writes to the store's `sort` field.
 *
 * A `field.sort()` holds one sort, so it gets the first one and nothing else,
 * as it always did: the endpoint behind it was never told it may receive a
 * list. Only a `field.multiSort()` gets every sorted column, in order.
 */
export function storeSortValue(
  sorting: readonly SortValue[] | undefined,
  multi: boolean,
): SortValue | SortValue[] | null {
  return multi ? toSortList(sorting ?? []) : sorting?.[0] || null;
}

/**
 * Whether the store's `sort` field carries every sorted column
 * (`field.multiSort()`) or one (`field.sort()`).
 */
export function isMultiSortSchema(schema: SchemaDefinition | undefined) {
  return schema?.sort?._config.type === "multiSort";
}

/**
 * Whether the table may sort by more than one column, as far as the store is
 * concerned: the default of `DataTableInfinite`'s `enableMultiSort`.
 *
 * A `field.sort()` store sends one sort to the endpoint, so a second one in
 * the table would be an order the header shows and the rows do not have. A
 * schema without a `sort` field sends none: the table sorts its own rows, by
 * as many columns as it likes.
 */
export function storeAllowsMultiSort(schema: SchemaDefinition | undefined) {
  return !schema?.sort || isMultiSortSchema(schema);
}

function isEmptyFilter(value: unknown) {
  return value == null || (Array.isArray(value) && value.length === 0);
}

/**
 * The store's filters as the table holds them: the given keys only, without
 * the empty ones (the store keeps `null` and `[]` where the table has no
 * entry).
 */
export function storeFilters(
  state: Record<string, unknown>,
  keys: Iterable<string>,
): Record<string, unknown> {
  const filters: Record<string, unknown> = {};
  for (const key of keys) {
    if (!isEmptyFilter(state[key])) filters[key] = state[key];
  }
  return filters;
}

/**
 * Filters compared by what they say, not by identity: the store parses its
 * values anew (a `{ operator, value }` object, the dates of a timerange), so
 * the echo of what the table sent is never the same object.
 */
export function filtersKey(filters: Record<string, unknown>) {
  return JSON.stringify(
    Object.keys(filters)
      .sort()
      .map((key) => [key, filters[key]]),
  );
}

export function DataTableStoreSync() {
  useDataTableStoreSync();
  return null;
}

/**
 * Hook version for more control - syncs filters, sorting, and selection
 */
export function useDataTableStoreSync() {
  const context = useStoreContext();
  const { table, filterFields, sorting, rowSelection } = useDataTable();
  const { setFilters } = useFilterActions();

  const lastSentFiltersRef = useRef<Record<string, unknown>>({});
  const lastSentSortRef = useRef("null");
  // The schema decides, not the table: see `storeSortValue`.
  const multiSort = isMultiSortSchema(context?.schema);
  const lastSentUuidRef = useRef<string>("");
  const isInitialMount = useRef(true);
  // What the table held the last time each effect below looked, as text. An
  // effect also runs when something else in its dependencies changes (the
  // filter fields, with every new set of facets): the table has then nothing
  // new to say, and what it holds may be a value the store has just replaced
  // and the table has not rendered yet. Writing that back undid a "back".
  const lastTableRef = useRef<{
    filters: string | null;
    sort: string | null;
    uuid: string | null;
  }>({ filters: null, sort: null, uuid: null });

  const columnFilters = table.state.columnFilters;

  // The store's state, to see the changes the table did not make.
  const adapter = context?.adapter;
  const subscribe = useCallback(
    (listener: () => void) => adapter?.subscribe(listener) ?? (() => {}),
    [adapter],
  );
  const storeState = useSyncExternalStore(
    subscribe,
    () => adapter?.getSnapshot().state as Record<string, unknown> | undefined,
    () =>
      (adapter?.getServerSnapshot?.() ?? adapter?.getSnapshot())?.state as
        | Record<string, unknown>
        | undefined,
  );
  // What the store held the last time it was looked at, as text.
  const lastSeenRef = useRef<{
    filters: string;
    sort: string;
    uuid: string;
  } | null>(null);

  // Store → table. Regression: the table only ever wrote to the store, so the
  // browser's back button changed the URL and the rows while the sidebar and
  // the command kept showing the filters of the page that was left.
  //
  // A value is taken over only if the store changed it and it is not what the
  // table last sent: the store's echo of a write is neither, and a default the
  // table holds without the store (a default sort) is left alone until the
  // store has a sort of its own to say.
  //
  // Declared before the effects that write: in one commit the store's echo of
  // the last write is then read against that write, and not against a newer
  // one the table is about to send.
  useEffect(() => {
    if (!storeState) return;

    const filterFieldKeys = new Set(
      filterFields?.map((f) => f.value as string) || [],
    );
    const filters = storeFilters(storeState, filterFieldKeys);
    const sort = toSortList(storeState.sort);
    const uuid = typeof storeState.uuid === "string" ? storeState.uuid : "";
    const seen = {
      filters: filtersKey(filters),
      sort: JSON.stringify(storeSortValue(sort, multiSort)),
      uuid,
    };
    const previous = lastSeenRef.current;
    lastSeenRef.current = seen;
    // The first look is the state the table was mounted with.
    if (!previous || isInitialMount.current) return;

    if (
      seen.filters !== previous.filters &&
      seen.filters !== filtersKey(lastSentFiltersRef.current)
    ) {
      lastSentFiltersRef.current = filters;
      table.setColumnFilters((current) => [
        // Filters on columns the store does not hold stay as they are.
        ...current.filter((filter) => !filterFieldKeys.has(filter.id)),
        ...Object.entries(filters).map(([id, value]) => ({ id, value })),
      ]);
    }

    if (seen.sort !== previous.sort && seen.sort !== lastSentSortRef.current) {
      lastSentSortRef.current = seen.sort;
      table.setSorting(sort);
    }

    if (
      seen.uuid !== previous.uuid &&
      seen.uuid !== lastSentUuidRef.current &&
      !table.options.enableMultiRowSelection
    ) {
      lastSentUuidRef.current = uuid;
      table.setRowSelection(uuid ? { [uuid]: true } : {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [storeState]);

  // Sync column filters
  useEffect(() => {
    if (!context) return;
    if (isInitialMount.current) {
      isInitialMount.current = false;
      const filterFieldKeys = new Set(
        filterFields?.map((f) => f.value as string) || [],
      );
      const currentFilters: Record<string, unknown> = {};
      for (const filter of columnFilters) {
        if (filterFieldKeys.has(filter.id)) {
          currentFilters[filter.id] = filter.value;
        }
      }

      // Seed table from BYOS on initial mount (handles URL hydration where
      // useState(defaultColumnFilters) missed the URL-derived values)
      const byosState = context.adapter.getSnapshot().state as Record<
        string,
        unknown
      >;
      for (const key of filterFieldKeys) {
        if (key in currentFilters) continue;
        const byosValue = byosState[key];
        if (byosValue == null) continue;
        if (Array.isArray(byosValue) && byosValue.length === 0) continue;
        table.getColumn(key)?.setFilterValue(byosValue);
        currentFilters[key] = byosValue;
      }

      lastSentFiltersRef.current = { ...currentFilters };
      lastTableRef.current.filters = filtersKey(currentFilters);
      lastSentSortRef.current = JSON.stringify(
        storeSortValue(sorting, multiSort),
      );
      const selectedKeys = Object.keys(rowSelection || {});
      lastSentUuidRef.current = selectedKeys.length > 0 ? selectedKeys[0] : "";
      return;
    }

    const filterFieldKeys = new Set(
      filterFields?.map((f) => f.value as string) || [],
    );

    const currentFilters: Record<string, unknown> = {};
    for (const filter of columnFilters) {
      if (filterFieldKeys.has(filter.id)) {
        currentFilters[filter.id] = filter.value;
      }
    }

    const tableKey = filtersKey(currentFilters);
    if (tableKey === lastTableRef.current.filters) return;
    lastTableRef.current.filters = tableKey;

    if (isStateEqual(currentFilters, lastSentFiltersRef.current)) {
      return;
    }
    // The store's own value, taken over above: the same filters, parsed anew.
    if (tableKey === filtersKey(lastSentFiltersRef.current)) return;

    const updates: Record<string, unknown> = { ...currentFilters };

    // Only null out keys that we previously sent — never clear BYOS filters
    // that were set externally (e.g. from URL) and not managed by this sync.
    for (const key of Object.keys(lastSentFiltersRef.current)) {
      if (!(key in currentFilters)) {
        updates[key] = null;
      }
    }

    lastSentFiltersRef.current = { ...currentFilters };
    setFilters(updates);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [columnFilters, context, filterFields, setFilters]);

  // Sync sorting
  useEffect(() => {
    if (!context) return;
    if (isInitialMount.current) return;

    const newSort = storeSortValue(sorting, multiSort);
    // Compared as text: a list is a new array on every render.
    const key = JSON.stringify(newSort);
    if (key === lastTableRef.current.sort) return;
    lastTableRef.current.sort = key;
    if (key === lastSentSortRef.current) return;

    lastSentSortRef.current = key;
    setFilters({ sort: newSort });
  }, [sorting, context, setFilters, multiSort]);

  // Sync row selection (single-select only — skip when multi-row selection is
  // enabled because rowSelection is used for checkbox bulk actions, not sheet)
  useEffect(() => {
    if (!context) return;
    if (isInitialMount.current) return;
    if (table.options.enableMultiRowSelection) return;

    const selectedKeys = Object.keys(rowSelection || {});
    const newUuid = selectedKeys.length > 0 ? selectedKeys[0] : null;
    const newUuidStr = newUuid || "";

    if (newUuidStr === lastTableRef.current.uuid) return;
    lastTableRef.current.uuid = newUuidStr;

    if (newUuidStr === lastSentUuidRef.current) {
      return;
    }

    lastSentUuidRef.current = newUuidStr;
    setFilters({ uuid: newUuid });
  }, [
    rowSelection,
    context,
    setFilters,
    table.options.enableMultiRowSelection,
  ]);
}
