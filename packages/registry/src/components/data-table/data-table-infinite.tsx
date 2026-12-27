"use client";

import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@dtf/registry/components/custom/table";
import {
  columnHeaderCellClassName,
  DataTableColumnHeader,
} from "@dtf/registry/components/data-table/data-table-column-header";
import { DataTableFilterControls } from "@dtf/registry/components/data-table/data-table-filter-controls";
import { DataTableFilterRail } from "@dtf/registry/components/data-table/data-table-filter-rail";
import { DataTableProvider } from "@dtf/registry/components/data-table/data-table-provider";
import { DataTableResetButton } from "@dtf/registry/components/data-table/data-table-reset-button";
import { DataTableToolbar } from "@dtf/registry/components/data-table/data-table-toolbar"; // TODO: check where to put this
import type { DataTableFilterField } from "@dtf/registry/components/data-table/types";
import { Button } from "@dtf/registry/components/ui/button";
import { useHotKey } from "@dtf/registry/hooks/use-hot-key";
import { useLocalStorage } from "@dtf/registry/hooks/use-local-storage";
import {
  getColumnOrderKey,
  getColumnPinningKey,
  getColumnVisibilityKey,
} from "@dtf/registry/lib/constants/local-storage";
import { formatCompactNumber } from "@dtf/registry/lib/format";
import { useStoreContext } from "@dtf/registry/lib/store/context";
import { useFilterActions } from "@dtf/registry/lib/store/hooks/useFilterActions";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import {
  dataTableFeatures,
  type DataTableFeatures,
} from "@dtf/registry/lib/table/features";
import { cn } from "@dtf/registry/lib/utils";
import { useControls } from "@dtf/registry/providers/controls";
import {
  type FetchNextPageOptions,
  type FetchPreviousPageOptions,
} from "@tanstack/react-query";
import type {
  ColumnDef,
  ColumnFiltersState,
  ColumnPinningState,
  ColumnVisibilityState,
  Row,
  RowData,
  RowSelectionState,
  SortingState,
  TableOptions,
  Table as TTable,
  Updater,
} from "@tanstack/react-table";
import {
  flexRender,
  functionalUpdate,
  Subscribe,
  useTable,
} from "@tanstack/react-table";
import { useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { LoaderCircle } from "lucide-react";
import * as React from "react";
import { storeAllowsMultiSort } from "./data-table-store-sync";
import {
  canLoadMore,
  columnPinningAttributes,
  columnPinningClassName,
  columnPinningStyle,
  columnPinningVars,
  columnSizeStyle,
  getVirtualRowEstimate,
  getVirtualSpacerHeights,
  measureVirtualRow,
  observeColumnPinning,
  parseColumnPinning,
} from "./utils";

// Module-level so the default has one identity across renders.
const NO_COLUMN_PINNING: ColumnPinningState = { start: [], end: [] };

// TODO: add a possible chartGroupBy
/**
 * BREAKING (v9): the `TValue` type parameter is gone.
 *
 * It forced every column in the array to share one cell-value type, which was
 * never true. v9 makes per-column `TValue` explicit (`ColumnDef<TFeatures,
 * TData, TValue>`, and `columnHelper.columns([...])` to preserve it), and the
 * `columns` table option is typed against the default `CellData`. Every call
 * site in this repo passed `unknown` anyway.
 */
export interface DataTableInfiniteProps<TData extends RowData> {
  columns: ColumnDef<DataTableFeatures, TData>[];
  /**
   * Extra classes for each row, re-evaluated whenever this callback's identity
   * changes — that is how live mode dims the rows behind it.
   *
   * Keep it stable (the React Compiler, or a `useCallback`): it is compared by
   * the row memo, so a fresh arrow per render re-renders every row on screen.
   */
  getRowClassName?: (row: Row<DataTableFeatures, TData>) => string;
  // REMINDER: make sure to pass the correct id to access the rows
  getRowId?: TableOptions<DataTableFeatures, TData>["getRowId"];
  data: TData[];
  defaultColumnFilters?: ColumnFiltersState;
  defaultColumnSorting?: SortingState;
  defaultRowSelection?: RowSelectionState;
  defaultColumnVisibility?: ColumnVisibilityState;
  /**
   * Columns pinned to an edge before the user changes anything, by column id:
   * `{ start: ["level"], end: [] }`. `start` is the left edge, `end` the right.
   * Stored per `tableId` like the column order and visibility.
   */
  defaultColumnPinning?: ColumnPinningState;
  /**
   * Whether Shift+click on a column header adds that column to the sort.
   *
   * Defaults to what the store can carry: on for a `field.multiSort()` (or a
   * schema without a `sort` field, where the table sorts its own rows), off
   * for a `field.sort()`, whose endpoint is only ever sent the first sort.
   * Turned off, Shift+click sorts like a plain click.
   */
  enableMultiSort?: boolean;
  filterFields?: DataTableFilterField<TData>[];
  // REMINDER: close to the same signature as the `facetedUniqueValues` slot on
  // `tableFeatures()`, but resolved rather than curried
  getFacetedUniqueValues?: (
    table: TTable<DataTableFeatures, TData>,
    columnId: string,
  ) => Map<string, number>;
  getFacetedMinMaxValues?: (
    table: TTable<DataTableFeatures, TData>,
    columnId: string,
  ) => undefined | [number, number];
  totalRows?: number;
  /**
   * How many rows match the active filters, as reported by the server.
   *
   * Must be authoritative relative to what `fetchNextPage` can actually return:
   * both the "Load More" button (`canLoadMore`) and the scroll auto-load stop
   * once `totalRowsFetched` reaches it. A value that under-reports the real
   * count makes the remaining rows unreachable, because there is no other way
   * to trigger a fetch. Leave it undefined rather than pass a guess — the
   * button then falls back to `hasNextPage` alone.
   */
  filterRows?: number;
  totalRowsFetched?: number;
  isFetching?: boolean;
  isLoading?: boolean;
  hasNextPage?: boolean;
  fetchNextPage: (
    options?: FetchNextPageOptions | undefined,
  ) => Promise<unknown>;
  fetchPreviousPage?: (
    options?: FetchPreviousPageOptions | undefined,
  ) => Promise<unknown>;
  renderLiveRow?: (props?: {
    row: Row<DataTableFeatures, TData>;
  }) => React.ReactNode;
  /**
   * Opt-in row virtualization for large loaded row sets. Off by default, in
   * which case every loaded row is mounted exactly as before.
   *
   * When on, only the rows in (and near) the scroll viewport are mounted;
   * spacer rows stand in for the rest so the scroll height, the sticky
   * header and the "Load More" footer keep their places. Selection and detail
   * state live in the table and the store, not in the row elements, so
   * unmounted rows keep theirs, and the table scrolls to the selected row so
   * it stays mounted. A `renderLiveRow` marker only mounts while its row is
   * inside the window. Rows are measured after mount, so `virtualRowHeight`
   * only has to be a close estimate.
   *
   * Give every column an explicit `size`: a column without one takes its
   * width from the cells that happen to be mounted, so it can change width as
   * the window moves.
   */
  virtualizeRows?: boolean;
  /** Estimated row height in px for virtualization. Defaults to 37. */
  virtualRowHeight?: number;
  /** Extra rows mounted above and below the viewport. Defaults to 8. */
  virtualOverscan?: number;
  // Used to store column order, visibility and pinning in local storage for specific data-table namespace
  tableId?: string;
  // Optional slots for extensibility
  commandSlot?: React.ReactNode;
  sheetSlot?: React.ReactNode;
  toolbarActions?: React.ReactNode;
  chartSlot?: React.ReactNode;
  footerSlot?: React.ReactNode;
  floatingBarSlot?: React.ReactNode;
  className?: string;
}

export function DataTableInfinite<TData extends RowData>({
  columns,
  getRowClassName,
  getRowId,
  data,
  defaultColumnFilters = [],
  defaultColumnSorting = [],
  defaultRowSelection = {},
  defaultColumnVisibility = {},
  defaultColumnPinning = NO_COLUMN_PINNING,
  enableMultiSort: enableMultiSortProp,
  filterFields = [],
  isFetching,
  isLoading,
  fetchNextPage,
  hasNextPage,
  fetchPreviousPage,
  totalRows,
  filterRows,
  totalRowsFetched = 0,
  getFacetedUniqueValues,
  getFacetedMinMaxValues,
  renderLiveRow,
  virtualizeRows = false,
  virtualRowHeight,
  virtualOverscan = 8,
  tableId = "infinite",
  commandSlot,
  sheetSlot,
  toolbarActions,
  chartSlot,
  footerSlot,
  floatingBarSlot,
  className,
}: DataTableInfiniteProps<TData>) {
  const [columnFilters, setColumnFilters] =
    React.useState<ColumnFiltersState>(defaultColumnFilters);
  const [sorting, setSorting] =
    React.useState<SortingState>(defaultColumnSorting);
  const [rowSelection, setRowSelection] =
    React.useState<RowSelectionState>(defaultRowSelection);
  const [columnOrder, setColumnOrder] = useLocalStorage<string[]>(
    getColumnOrderKey(tableId),
    [],
  );
  const [columnVisibility, setColumnVisibility] =
    useLocalStorage<ColumnVisibilityState>(
      getColumnVisibilityKey(tableId),
      defaultColumnVisibility,
    );
  // `unknown`: what is stored may be anything (see `parseColumnPinning`), so
  // it is checked on the way out and again before an updater sees it.
  const [storedColumnPinning, setStoredColumnPinning] =
    useLocalStorage<unknown>(
      getColumnPinningKey(tableId),
      defaultColumnPinning,
    );
  // The first default, as `useLocalStorage` keeps it: a `defaultColumnPinning`
  // written inline must not hand out new state, and so a new table, on every
  // render.
  const [fallbackColumnPinning] = React.useState(defaultColumnPinning);
  const columnPinning = parseColumnPinning(
    storedColumnPinning,
    fallbackColumnPinning,
  );
  const setColumnPinning = React.useCallback(
    (updater: Updater<ColumnPinningState>) =>
      setStoredColumnPinning((stored: unknown) =>
        functionalUpdate(
          updater,
          parseColumnPinning(stored, fallbackColumnPinning),
        ),
      ),
    [setStoredColumnPinning, fallbackColumnPinning],
  );
  const tableRef = React.useRef<HTMLTableElement>(null);
  const { schema } = useStoreContext();
  const enableMultiSort = enableMultiSortProp ?? storeAllowsMultiSort(schema);

  // Detect if a select column exists to enable multi-row selection
  const hasSelectColumn = React.useMemo(
    () => columns.some((col) => col.meta?.kind === "select"),
    [columns],
  );

  const onScroll = React.useCallback(
    (e: React.UIEvent<HTMLElement>) => {
      const onPageBottom =
        Math.ceil(e.currentTarget.scrollTop + e.currentTarget.clientHeight) >=
        e.currentTarget.scrollHeight;

      if (onPageBottom && !isFetching && totalRowsFetched < (filterRows ?? 0)) {
        fetchNextPage();
      }
    },
    [fetchNextPage, isFetching, filterRows, totalRowsFetched],
  );

  // See `canLoadMore` — `hasNextPage` stays true past the final row because the
  // API only signals the end with an empty page.
  const hasMoreToLoad = canLoadMore({
    hasNextPage,
    filterRows,
    totalRowsFetched,
  });

  /**
   * BREAKING (v9): the options object has to be memoized by the caller.
   *
   * `useTable` ends with `useMemo(() => ({ ...table, options, state }), [table,
   * options, state])`, so an inline literal hands back a *new* table object on
   * every render — v8's `useReactTable` returned one stable instance. That
   * identity is what `DataTableProvider` memoizes its context value on, so an
   * unmemoized literal re-renders every `useDataTable()` consumer (toolbar,
   * filter controls, command, sheet, floating bar) and re-runs the
   * `useReactTableSync` effect on each ResizeObserver tick, `isFetching` flip
   * and live poll.
   */
  const tableOptions = React.useMemo(
    () => ({
      // Row models, filter fns and sort fns all live on the feature set in v9 —
      // see `lib/table/features.ts`.
      features: dataTableFeatures,
      // This table paginates on the server (cursor-based, via `fetchNextPage`),
      // so client pagination must be off. It is not optional: the shared feature
      // set registers `paginatedRowModel` for the paginated blocks, and v9
      // routes `getRowModel()` through it whenever that slot exists and this
      // flag is falsy — silently truncating every page to the default pageSize
      // of 10.
      manualPagination: true,
      data,
      columns,
      state: {
        columnFilters,
        sorting,
        columnVisibility,
        rowSelection,
        columnOrder,
        columnPinning,
      },
      enableMultiRowSelection: hasSelectColumn,
      enableMultiSort,
      columnResizeMode: "onChange" as const,
      getRowId,
      onColumnVisibilityChange: setColumnVisibility,
      onColumnFiltersChange: setColumnFilters,
      onRowSelectionChange: setRowSelection,
      onSortingChange: setSorting,
      onColumnOrderChange: setColumnOrder,
      onColumnPinningChange: setColumnPinning,
      debugAll: process.env.NEXT_PUBLIC_TABLE_DEBUG === "true",
      // Kept on `meta` for consumers that declared it in `react-table.d.ts`;
      // `Row` reads the prop, not this — see the reminder on that prop.
      meta: { getRowClassName },
    }),
    [
      data,
      columns,
      columnFilters,
      sorting,
      columnVisibility,
      rowSelection,
      columnOrder,
      columnPinning,
      hasSelectColumn,
      enableMultiSort,
      getRowId,
      setColumnVisibility,
      setColumnFilters,
      setRowSelection,
      setSorting,
      setColumnOrder,
      setColumnPinning,
      getRowClassName,
    ],
  );

  const table = useTable(tableOptions);

  // Clear multi-select when filters or sorting change
  React.useEffect(() => {
    if (hasSelectColumn) {
      setRowSelection({});
    }
  }, [columnFilters, sorting, hasSelectColumn, setRowSelection]);

  // NOTE: Filter, sort, and selection syncing is now handled by DataTableStoreSync

  const rows = table.getRowModel().rows;

  /**
   * The sticky header sits inside the scroll container, above the rows, so
   * the virtualizer needs its height as `scrollMargin` to line its window up
   * with the rows rather than with the top of the container. Measured rather
   * than assumed: a wrapped or taller header would otherwise shift the
   * window by the difference.
   */
  const [scrollMargin, setScrollMargin] = React.useState(0);
  React.useEffect(() => {
    if (!virtualizeRows) return;
    const header = tableRef.current?.querySelector("thead");
    const height = header?.getBoundingClientRect().height ?? 0;
    setScrollMargin((previous) => (previous === height ? previous : height));
  }, [virtualizeRows, columnVisibility, columnOrder]);

  const {
    virtualItems,
    totalSize: virtualTotalSize,
    measureElement,
    scrollToIndex,
  } = useRowWindow({
    rows,
    enabled: virtualizeRows,
    tableRef,
    rowHeight: virtualRowHeight,
    overscan: virtualOverscan,
    scrollMargin,
  });
  const spacerHeights = getVirtualSpacerHeights({
    virtualItems,
    totalSize: virtualTotalSize,
    scrollMargin,
  });
  // The rows actually mounted: the virtual window when virtualizing, every
  // loaded row otherwise. The index is the row's position in the full set.
  const renderedRows = virtualizeRows
    ? virtualItems.flatMap((item) => {
        const row = rows[item.index];
        return row ? [{ row, index: item.index }] : [];
      })
    : rows.map((row, index) => ({ row, index }));

  /**
   * https://tanstack.com/table/latest/docs/guide/column-sizing#advanced-column-resizing-performance
   * Instead of calling `column.getSize()` on every render for every header
   * and especially every data cell (very expensive),
   * we will calculate all column sizes at once at the root table level in a useMemo
   * and pass the column sizes down as CSS variables to the <table> element.
   */
  const columnSizeVars = React.useMemo(() => {
    const headers = table.getFlatHeaders();
    const colSizes: { [key: string]: string } = {};
    for (let i = 0; i < headers.length; i++) {
      const header = headers[i]!;
      // REMINDER: replace "." with "-" to avoid invalid CSS variable name (e.g. "timing.dns" -> "timing-dns")
      colSizes[`--header-${header.id.replaceAll(".", "-")}-size`] =
        `${header.getSize()}px`;
      colSizes[`--col-${header.column.id.replaceAll(".", "-")}-size`] =
        `${header.column.getSize()}px`;
    }
    // Offsets of the pinned columns, until they are measured below.
    return {
      ...colSizes,
      ...columnPinningVars(table.getVisibleLeafColumns()),
    };
  }, [
    table.state.columnResizing,
    table.state.columnSizing,
    table.state.columnVisibility,
    table.state.columnPinning,
  ]);

  // The sums above assume every column renders at its size. The table
  // stretches to its container, so the real offsets are measured.
  React.useLayoutEffect(() => {
    if (tableRef.current) return observeColumnPinning(tableRef.current);
  }, [
    table.state.columnPinning,
    table.state.columnVisibility,
    table.state.columnOrder,
  ]);

  useHotKey(() => {
    setColumnOrder([]);
    setColumnVisibility(defaultColumnVisibility);
    setColumnPinning(defaultColumnPinning);
  }, "u");

  const { setFilters } = useFilterActions();

  /**
   * REMINDER: the detail row id is deliberately *not* read here.
   * Subscribing to it at this level re-rendered the entire table on every
   * detail click, and — because the callback closed over it — handed every
   * `MemoizedRow` a new `onRowClick`, so all rows re-rendered too. Each row
   * reads its own detail state instead and passes it back in, which keeps this
   * callback stable across selections.
   */
  const onRowClick = React.useCallback(
    (row: Row<DataTableFeatures, TData>, isDetail: boolean) => {
      if (hasSelectColumn) {
        setFilters({ uuid: isDetail ? null : row.id });
      } else {
        row.toggleSelected();
      }
    },
    [hasSelectColumn, setFilters],
  );

  return (
    <DataTableProvider
      table={table}
      columns={columns}
      filterFields={filterFields}
      columnFilters={columnFilters}
      sorting={sorting}
      rowSelection={rowSelection}
      columnOrder={columnOrder}
      columnVisibility={columnVisibility}
      enableColumnOrdering={true}
      isLoading={isFetching || isLoading}
      totalRows={totalRows}
      // Verbatim, no client-side stand-in: consumers that only display a
      // number fall back themselves (`DataTableToolbar`), and anything that
      // promises it to the server must not be handed the loaded-row count as
      // if it were the match count.
      filterRows={filterRows}
      getFacetedUniqueValues={getFacetedUniqueValues}
      getFacetedMinMaxValues={getFacetedMinMaxValues}
    >
      {/*
        The viewport is the frame: the sidebar and the main column are both
        exactly one screen tall, and the only things that scroll are the filter
        list and the table container. Nothing here depends on a measured
        height, so the page itself can never grow past the viewport.
      */}
      <div
        className={cn(
          "flex h-screen w-full flex-col sm:flex-row",
          // Single source of truth for the panel width: the panel, its inner
          // wrapper and the main pane's `max-width` all read this variable so
          // they animate in lockstep.
          "sm:[--controls-width:13rem] md:[--controls-width:18rem]",
        )}
        style={columnSizeVars as React.CSSProperties}
      >
        <FilterPanel>
          <div className="border-border bg-background shrink-0 border-b p-2">
            <div className="flex h-[46px] items-center justify-between gap-3">
              <p className="text-foreground px-2 font-medium">Filters</p>
              <div>
                {table.state.columnFilters.length ? (
                  <DataTableResetButton />
                ) : null}
              </div>
            </div>
          </div>
          {/* REMINDER: no top padding - it would offset the first filter row */}
          <div className="min-h-0 flex-1 px-2 pb-2 sm:overflow-y-scroll">
            <DataTableFilterControls />
          </div>
          {footerSlot ? (
            <div className="border-border bg-background shrink-0 border-t p-4">
              {footerSlot}
            </div>
          ) : null}
        </FilterPanel>
        <div
          className={cn(
            "border-border relative flex h-full max-w-full flex-1 flex-col",
            // Collapsed, the panel is w-0 and the border would sit on the
            // viewport edge. Keep the 1px so nothing shifts, drop the colour.
            "sm:border-l sm:border-l-transparent",
            "sm:group-data-[expanded=true]/controls:border-l-border",
            // Chrome issue
            "sm:group-data-[expanded=true]/controls:max-w-[calc(100%-var(--controls-width))]",
            // Matches the panel's own transition: without it the pane snaps to
            // its final width while the panel is still sliding.
            "transition-[max-width,border-color] duration-200 ease-linear motion-reduce:transition-none",
          )}
        >
          <DataTableFilterRail />
          <div
            className={cn(
              "bg-background flex shrink-0 flex-col gap-4 p-2 pb-4",
              // Above the table so the command palette's popover overlays it.
              "relative z-10",
            )}
          >
            {commandSlot}
            {/* TBD: better flexibility with compound components? */}
            <DataTableToolbar
              renderActions={toolbarActions ? () => toolbarActions : undefined}
            />
            {chartSlot}
          </div>
          {/* `min-h-0` lets the flex item shrink so the table container scrolls instead of the page. */}
          <div className="z-0 min-h-0 flex-1">
            <Table
              ref={tableRef}
              onScroll={onScroll}
              aria-rowcount={virtualizeRows ? rows.length : undefined}
              // REMINDER: https://stackoverflow.com/questions/50361698/border-style-do-not-work-with-sticky-position-element
              className="border-separate border-spacing-0"
              containerClassName="max-h-full"
            >
              <TableHeader className={cn("bg-background sticky top-0 z-20")}>
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow
                    key={headerGroup.id}
                    className={cn(
                      "bg-muted/50 hover:bg-muted/50",
                      "*:border-t [&>:not(:last-child)]:border-r",
                    )}
                  >
                    {headerGroup.headers.map((header) => {
                      return (
                        <TableHead
                          key={header.id}
                          {...columnPinningAttributes(header.column)}
                          style={{
                            ...columnSizeStyle(
                              header.column,
                              `--header-${header.id.replaceAll(".", "-")}-size`,
                              "min",
                            ),
                            ...columnPinningStyle(header.column),
                          }}
                          className={cn(
                            "border-border relative truncate border-b select-none last:[&>.cursor-col-resize]:opacity-0",
                            columnHeaderCellClassName,
                            columnPinningClassName(header.column),
                            // Above the resize handles (`z-10`) of the headers
                            // that scroll under a pinned one.
                            header.column.getIsPinned() && "sm:z-20",
                            header.column.columnDef.meta?.headerClassName,
                          )}
                          aria-sort={
                            header.column.getIsSorted() === "asc"
                              ? "ascending"
                              : header.column.getIsSorted() === "desc"
                                ? "descending"
                                : "none"
                          }
                        >
                          {header.isPlaceholder ? null : typeof header.column
                              .columnDef.header === "string" ? (
                            // A plain label gets the column menu too (without sorting).
                            <DataTableColumnHeader
                              column={header.column}
                              title={header.column.columnDef.header}
                              plainLabel
                              className="truncate"
                            />
                          ) : (
                            flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )
                          )}
                          {header.column.getCanResize() && (
                            <div
                              onDoubleClick={() => header.column.resetSize()}
                              onMouseDown={header.getResizeHandler()}
                              onTouchStart={header.getResizeHandler()}
                              className={cn(
                                "user-select-none absolute top-0 -right-2 z-10 flex h-full w-4 cursor-col-resize touch-none justify-center",
                                "before:bg-border before:absolute before:inset-y-0 before:w-px before:translate-x-px",
                              )}
                            />
                          )}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody
                id="content"
                tabIndex={-1}
                className="outline-primary outline-1 -outline-offset-1 transition-colors outline-none focus-visible:outline-solid"
                // REMINDER: keeps the first rows out from under the sticky
                // header when "skip to content" focuses the body
                style={{ scrollMarginTop: "40px" }}
              >
                {rows.length ? (
                  <React.Fragment>
                    {virtualizeRows && spacerHeights.top > 0 ? (
                      <VirtualSpacerRow
                        height={spacerHeights.top}
                        colSpan={columns.length}
                        position="top"
                      />
                    ) : null}
                    {renderedRows.map(({ row, index }) => {
                      const liveRow = renderLiveRow?.({ row });
                      return (
                        // REMINDER: if we want to add arrow navigation https://github.com/TanStack/table/discussions/2752#discussioncomment-192558
                        <React.Fragment key={row.id}>
                          {liveRow}
                          <MemoizedRow
                            row={row}
                            selected={row.getIsSelected()}
                            isMultiSelect={hasSelectColumn}
                            onRowClick={onRowClick}
                            getRowClassName={getRowClassName}
                            virtualIndex={virtualizeRows ? index : undefined}
                            measureElement={
                              virtualizeRows ? measureElement : undefined
                            }
                            hasLiveRow={
                              virtualizeRows
                                ? liveRow != null && liveRow !== false
                                : undefined
                            }
                          />
                        </React.Fragment>
                      );
                    })}
                    {virtualizeRows && spacerHeights.bottom > 0 ? (
                      <VirtualSpacerRow
                        height={spacerHeights.bottom}
                        colSpan={columns.length}
                        position="bottom"
                      />
                    ) : null}
                  </React.Fragment>
                ) : (
                  <React.Fragment>
                    {renderLiveRow?.()}
                    <TableRow>
                      <TableCell
                        colSpan={columns.length}
                        className="h-24 text-center"
                      >
                        No results.
                      </TableCell>
                    </TableRow>
                  </React.Fragment>
                )}
                <TableRow className="hover:bg-transparent data-[state=selected]:bg-transparent">
                  <TableCell colSpan={columns.length} className="text-center">
                    {hasMoreToLoad || isFetching || isLoading ? (
                      <Button
                        disabled={isFetching || isLoading}
                        onClick={() => fetchNextPage()}
                        variant="outline"
                      >
                        {isFetching ? (
                          <LoaderCircle className="mr-2 h-4 w-4 animate-spin" />
                        ) : null}
                        Load More
                      </Button>
                    ) : (
                      <p className="text-muted-foreground text-sm">
                        No more data to load (
                        <span className="font-mono font-medium">
                          {formatCompactNumber(filterRows ?? 0)}
                        </span>{" "}
                        of{" "}
                        <span className="font-mono font-medium">
                          {formatCompactNumber(totalRows ?? 0)}
                        </span>{" "}
                        rows)
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              </TableBody>
            </Table>
          </div>
        </div>
      </div>
      {virtualizeRows ? (
        <VirtualSelectionScroll
          rows={rows}
          isMultiSelect={hasSelectColumn}
          rowSelection={rowSelection}
          scrollToIndex={scrollToIndex}
        />
      ) : null}
      {sheetSlot}
      {floatingBarSlot}
    </DataTableProvider>
  );
}

const NO_VIRTUAL_ITEMS: VirtualItem[] = [];

/**
 * The row virtualizer, behind plain values.
 *
 * REMINDER: "use no memo" is deliberate, and it is why this is its own hook.
 * `useVirtualizer` returns one stable instance whose methods read mutable
 * state, so a compiled caller caches `getVirtualItems()` and `getTotalSize()`
 * on that identity and the window never moves. Opted out here, the hook
 * re-reads them on every render and hands its caller values that change when
 * the window does, whether or not the React Compiler compiles that caller.
 */
function useRowWindow<TData extends RowData>({
  rows,
  enabled,
  tableRef,
  rowHeight,
  overscan,
  scrollMargin,
}: {
  rows: Row<DataTableFeatures, TData>[];
  enabled: boolean;
  tableRef: React.RefObject<HTMLTableElement | null>;
  rowHeight?: number;
  overscan: number;
  scrollMargin: number;
}) {
  "use no memo";

  // Keyed by row id so a measured height follows its row when live mode
  // prepends a page and every index shifts. Memoized by hand (no compiler
  // here): the virtualizer rebuilds the measurement of every loaded row
  // whenever this function's identity changes.
  const getItemKey = React.useCallback(
    (index: number) => rows[index]?.id ?? index,
    [rows],
  );

  const virtualizer = useVirtualizer<HTMLDivElement, HTMLTableRowElement>({
    count: enabled ? rows.length : 0,
    // The scroll container is the wrapper `Table` renders around the
    // `<table>` element `tableRef` points at. Returning null while
    // virtualization is off keeps the default path free of scroll listeners.
    getScrollElement: () =>
      enabled
        ? ((tableRef.current?.parentElement as HTMLDivElement | null) ?? null)
        : null,
    estimateSize: () => getVirtualRowEstimate(rowHeight),
    // Includes a live marker in front of the row, see `measureVirtualRow`.
    measureElement: measureVirtualRow,
    overscan: Number.isFinite(overscan) ? Math.max(0, Math.floor(overscan)) : 8,
    scrollMargin,
    // Keeps `scrollToIndex` from parking a row under the sticky header.
    scrollPaddingStart: scrollMargin,
    getItemKey,
    // A plausible first viewport, so the first paint mounts a screenful of
    // rows instead of only the overscan rows before the container is measured.
    initialRect: { width: 0, height: 640 },
  });

  return {
    virtualItems: enabled ? virtualizer.getVirtualItems() : NO_VIRTUAL_ITEMS,
    totalSize: virtualizer.getTotalSize(),
    measureElement: virtualizer.measureElement,
    scrollToIndex: virtualizer.scrollToIndex,
  };
}

/**
 * Scrolls the virtualized table to the selected row whenever the selection
 * changes, so that row is mounted.
 *
 * The detail sheet moves the selection with the arrow keys without touching
 * the table, and on close it hands focus back with `getElementById`. A row
 * outside the window is not in the document, so focus was dropped instead.
 *
 * REMINDER: a component of its own, rendering nothing, because the detail row
 * id must not be read in `DataTableInfinite` (see the reminder on
 * `onRowClick`).
 */
function VirtualSelectionScroll<TData extends RowData>({
  rows,
  isMultiSelect,
  rowSelection,
  scrollToIndex,
}: {
  rows: Row<DataTableFeatures, TData>[];
  isMultiSelect: boolean;
  rowSelection: RowSelectionState;
  scrollToIndex: (index: number) => void;
}) {
  // Multi-select opens the sheet from `uuid`; single-select from the one
  // selected row.
  const detailId = useFilterState((s) =>
    isMultiSelect && typeof s.uuid === "string" ? s.uuid : null,
  );
  const selectedId = isMultiSelect
    ? detailId
    : (Object.keys(rowSelection).find((id) => rowSelection[id]) ?? null);

  // The latest rows without making them a reason to scroll: a new page must
  // not pull the table back to the selection.
  const rowsRef = React.useRef(rows);
  React.useEffect(() => {
    rowsRef.current = rows;
  });

  React.useEffect(() => {
    if (!selectedId) return;
    const index = rowsRef.current.findIndex((row) => row.id === selectedId);
    // "auto" (the default) leaves the table alone when the row is in view.
    if (index !== -1) scrollToIndex(index);
  }, [selectedId, scrollToIndex]);

  return null;
}

/**
 * Stands in for the unmounted rows above or below the virtualized window.
 * One cell spanning every column, no padding and no border, so it contributes
 * exactly its height to the scroll container and nothing else. Hidden from
 * assistive tech: the rows it replaces are announced through `aria-rowcount`
 * on the table and `aria-rowindex` on the mounted rows.
 */
function VirtualSpacerRow({
  height,
  colSpan,
  position,
}: {
  height: number;
  colSpan: number;
  position: "top" | "bottom";
}) {
  return (
    <TableRow
      aria-hidden="true"
      data-virtual-spacer={position}
      className="border-0 hover:bg-transparent"
      style={{ height }}
    >
      <TableCell colSpan={colSpan} className="p-0" style={{ height }} />
    </TableRow>
  );
}

/**
 * The filter controls column. Collapsing animates `width` — `display` can't be
 * transitioned — so the inner wrapper holds its own width and the content
 * slides out of view instead of reflowing on every frame. Mirrors the shadcn
 * sidebar's `transition-[width] duration-200 ease-linear`.
 */
function FilterPanel({ children }: { children: React.ReactNode }) {
  const { open } = useControls();

  return (
    <div
      // `hidden sm:flex` is the breakpoint only; the collapsed state is `w-0`,
      // which leaves the filters focusable — hence `inert`.
      inert={!open}
      className={cn(
        "h-full w-full flex-col sm:w-(--controls-width) sm:shrink-0",
        "sm:group-data-[expanded=false]/controls:w-0",
        "hidden overflow-hidden transition-[width] duration-200 ease-linear sm:flex",
        "motion-reduce:transition-none",
      )}
    >
      <div className="flex h-full w-full flex-col sm:w-(--controls-width)">
        {children}
      </div>
    </div>
  );
}

/**
 * REMINDER: this is the heaviest component in the table if lots of rows
 * Some other components are rendered more often necessary, but are fixed size (not like rows that can grow in height)
 * e.g. DataTableFilterControls, DataTableFilterCommand, DataTableToolbar, DataTableHeader
 */

function Row<TData extends RowData>({
  row,
  selected,
  isMultiSelect,
  onRowClick,
  getRowClassName,
  virtualIndex,
  measureElement,
  hasLiveRow,
}: {
  row: Row<DataTableFeatures, TData>;
  // REMINDER: row.getIsSelected(); - just for memoization
  selected?: boolean;
  // Whether the table renders a select column (multi-select + detail sheet)
  isMultiSelect: boolean;
  onRowClick: (row: Row<DataTableFeatures, TData>, isDetail: boolean) => void;
  /**
   * REMINDER: taken as a prop rather than read back off
   * `row.table.options.meta`. Compiled, `cn(..., row.table.options.meta
   * ?.getRowClassName?.(row))` caches on `row` identity alone — the callback is
   * invisible to the compiler behind that method chain — so the class was
   * computed once per row object and never again. This row used to subscribe to
   * `live` to force the recompute; the subscription re-rendered every row on
   * every toggle and changed nothing. As a prop the callback is a real
   * dependency of both the compiler and the `MemoizedRow` comparator, so the
   * class follows live mode and nothing else re-renders for it.
   */
  getRowClassName?: (row: Row<DataTableFeatures, TData>) => string;
  /**
   * Position in the full row set, only set while virtualizing. Goes on the
   * element as `data-index` (how the virtualizer knows which row it measured)
   * and as `aria-rowindex` (how assistive tech knows where the mounted window
   * sits in the full set).
   */
  virtualIndex?: number;
  /** The virtualizer's measuring ref, only set while virtualizing. */
  measureElement?: (node: HTMLTableRowElement | null) => void;
  /**
   * Whether a `renderLiveRow` marker sits in front of this row, only set while
   * virtualizing. The marker's height counts towards this row's measured
   * height, and a sibling appearing or leaving does not resize the row, so
   * nothing else would trigger the re-measure.
   */
  hasLiveRow?: boolean;
}) {
  /**
   * REMINDER: selects a boolean, not the uuid itself, so `useSyncExternalStore`
   * bails out for every row whose detail state did not flip. `isMultiSelect`
   * belongs *inside* the selector: in single-select mode `DataTableStoreSync`
   * still writes the selected row id to `uuid`, and folding the flag in keeps
   * that write from waking any row at all.
   */
  const isDetail = useFilterState((s) => isMultiSelect && s.uuid === row.id);

  const handleClick = React.useCallback(() => {
    onRowClick(row, isDetail);
  }, [onRowClick, row, isDetail]);

  const rowRef = React.useRef<HTMLTableRowElement | null>(null);
  const setRowRef = React.useCallback(
    (node: HTMLTableRowElement | null) => {
      rowRef.current = node;
      measureElement?.(node);
    },
    [measureElement],
  );
  React.useLayoutEffect(() => {
    if (hasLiveRow === undefined || !rowRef.current) return;
    measureElement?.(rowRef.current);
  }, [hasLiveRow, measureElement]);

  return (
    <TableRow
      ref={measureElement ? setRowRef : undefined}
      id={row.id}
      tabIndex={0}
      data-index={virtualIndex}
      aria-rowindex={virtualIndex === undefined ? undefined : virtualIndex + 1}
      // Single-select: data-state="selected" for the selected row
      // Multi-select: data-detail + data-checked are independent (a row can be both)
      data-state={!isMultiSelect && selected ? "selected" : undefined}
      data-detail={isDetail ? "" : undefined}
      data-checked={isMultiSelect && selected ? "" : undefined}
      onClick={handleClick}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          handleClick();
        }
      }}
      className={cn(
        "[&>:not(:last-child)]:border-r",
        "outline-primary focus-visible:bg-muted/50 outline-1 -outline-offset-1 transition-colors outline-none focus-visible:outline-solid",
        "data-[state=selected]:outline-solid",
        "data-detail:outline-solid",
        // Pinned cells are sticky and stack above the row, outline included,
        // which cut the ring at every pinned column. So the same ring is
        // drawn once more by `::after`, level with the pinned cells and after
        // them in the row: it paints on top and runs unbroken.
        "relative after:pointer-events-none after:absolute after:inset-0 after:z-10 after:border after:border-transparent",
        "focus-visible:after:border-primary data-detail:after:border-primary data-[state=selected]:after:border-primary",
        "data-checked:bg-muted/50",
        getRowClassName?.(row),
      )}
    >
      {/*
        REMINDER: the cells read table state behind method calls
        (`row.getVisibleCells()` → `columnVisibility` + `columnOrder`,
        `row.getIsSelected()` in the select column's checkbox), which the React
        Compiler cannot see. Compiled, it caches this callback on `row` identity
        and the `<Subscribe>` element on that callback, so the whole subtree is
        an unchanged element that React bails out of re-rendering — no prop
        change on `Row`, and no parent re-render, can reach it. Every slice the
        cells render from therefore has to be selected here: `Subscribe`'s own
        store subscription is the only thing that re-runs them. That is what
        lets the rest of the file stay compiled instead of opting out with
        "use no memo".
        https://tanstack.com/table/latest/docs/framework/react/guide/react-compiler
      */}
      <Subscribe
        source={row.table.store}
        selector={(state) => ({
          columnVisibility: state.columnVisibility,
          columnOrder: state.columnOrder,
          columnPinning: state.columnPinning,
          // REMINDER: this row's own selection, not the whole `rowSelection`
          // map — `shallow` then re-renders the rows that actually flipped
          // instead of every mounted row on every checkbox click.
          selected: state.rowSelection?.[row.id] ?? false,
        })}
      >
        {() =>
          row.getVisibleCells().map((cell) => (
            <TableCell
              key={cell.id}
              style={{
                ...columnSizeStyle(
                  cell.column,
                  `--col-${cell.column.id.replaceAll(".", "-")}-size`,
                  "max",
                ),
                ...columnPinningStyle(cell.column),
              }}
              className={cn(
                "border-border truncate border-b",
                columnPinningClassName(cell.column),
                cell.column.columnDef.meta?.cellClassName,
              )}
            >
              {flexRender(cell.column.columnDef.cell, cell.getContext())}
            </TableCell>
          ))
        }
      </Subscribe>
    </TableRow>
  );
}

/**
 * REMINDER: this comparator cannot be dropped in favour of the React Compiler.
 * `createCoreRowModel` memoizes on `[table.options.data]`, so every
 * `fetchNextPage` rebuilds the core row model and hands back a *new* `row`
 * object for every already-rendered row. Comparing by `row.id` says "same row,
 * same render" — a fact about this table that the compiler cannot infer, since
 * it can only ever key on the identity it is given. Without it, each page fetch
 * re-runs `cn()` (tailwind-merge), `getVisibleCells()` and a full reconcile for
 * every row on screen, and that count only grows as you scroll.
 *
 * REMINDER: the id alone is not enough. A row action edits a row in place —
 * same id, new contents — and comparing ids only holds the old cells on screen
 * until a filter change or a reload rebuilds the table (a delete looks like it
 * works, because the row leaves the list entirely). `row.original` is the
 * identity of the underlying record, so a row the server changed always
 * re-renders.
 *
 * It costs the memo nothing on the path it was written for: `fetchNextPage`
 * appends a page and leaves the earlier ones referentially untouched, so
 * `original` is identical for every row already on screen. A full refetch is
 * the other story — react-query's `replaceEqualDeep` bails out of non-plain
 * values, and one `Date` on the row (`date`, here) is enough to make it hand
 * back a fresh object for every row, changed or not. So an action's
 * invalidation re-renders the mounted rows once. That is the price of never
 * showing a stale row, and it is paid per action, not per scroll.
 */
const MemoizedRow = React.memo(
  Row,
  (prev, next) =>
    prev.row.id === next.row.id &&
    prev.row.original === next.row.original &&
    prev.selected === next.selected &&
    prev.isMultiSelect === next.isMultiSelect &&
    prev.onRowClick === next.onRowClick &&
    // Changes when live mode is toggled, see the prop's own reminder.
    prev.getRowClassName === next.getRowClassName &&
    // A prepended live page shifts every index; the row must re-render so
    // `data-index` and `aria-rowindex` follow it. Both are undefined (and
    // therefore equal) while virtualization is off.
    prev.virtualIndex === next.virtualIndex &&
    prev.measureElement === next.measureElement &&
    prev.hasLiveRow === next.hasLiveRow,
) as typeof Row;
