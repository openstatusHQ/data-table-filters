"use client";

import {
  TimelineChart,
  type TimelineChartSeries,
} from "@dtf/registry/components/data-table/data-table-chart/timeline-chart";
import { DataTableFilterCommand } from "@dtf/registry/components/data-table/data-table-filter-command";
import { DataTableInfinite } from "@dtf/registry/components/data-table/data-table-infinite";
import { LiveButton } from "@dtf/registry/components/data-table/data-table-live/live-button";
import { LiveRow } from "@dtf/registry/components/data-table/data-table-live/live-row";
import { DataTableRefreshButton } from "@dtf/registry/components/data-table/data-table-refresh-button";
import { useLiveMode } from "@dtf/registry/hooks/use-live-mode";
import {
  applyFacets,
  getFacetedMinMaxValues,
  getFacetedUniqueValues,
  getMetaPage,
  refreshDataTableQuery,
} from "@dtf/registry/lib/data-table";
import { isActive } from "@dtf/registry/lib/filters";
import { useNuqsAdapter } from "@dtf/registry/lib/store/adapters/nuqs";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import {
  generateColumns,
  generateFilterFields,
  generateSheetFields,
  getDefaultColumnVisibility,
} from "@dtf/registry/lib/table-schema";
import { cn } from "@dtf/registry/lib/utils";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import * as React from "react";
import { SheetSlot } from "../client";
import { Footer } from "../footer";
import {
  getLevelRowClassName,
  tableSchema,
  type ColumnSchema,
} from "../table-schema";
import { timingPhasesColumn } from "../timing-phases";
import { dataOptions } from "./query-options";
import { filterSchema, type FilterState, type SearchParams } from "./schema";

const columns = [
  ...generateColumns<ColumnSchema>(tableSchema.definition),
  timingPhasesColumn<ColumnSchema>(),
];
const filterFields = generateFilterFields<ColumnSchema>(tableSchema.definition);
const sheetFields = generateSheetFields<ColumnSchema>(tableSchema.definition);
const defaultColumnVisibility = getDefaultColumnVisibility(
  tableSchema.definition,
);

const CHART_SERIES: TimelineChartSeries[] = [
  { key: "error", label: "Error" },
  { key: "warning", label: "Warning" },
  { key: "info", label: "Info" },
];

/** URL state that is not a column filter. */
const STATE_KEYS = new Set([
  "sort",
  "uuid",
  "size",
  "direction",
  "cursor",
  "live",
]);

export function Client({ initialState }: { initialState: SearchParams }) {
  const adapter = useNuqsAdapter(filterSchema.definition, {
    id: "postgres",
    initialState,
  });

  return (
    <DataTableStoreProvider adapter={adapter}>
      <Table />
    </DataTableStoreProvider>
  );
}

function Table() {
  const search = useFilterState<FilterState>();
  const queryClient = useQueryClient();
  const {
    data,
    isFetching,
    isLoading,
    fetchNextPage,
    hasNextPage,
    fetchPreviousPage,
  } = useInfiniteQuery(dataOptions(search));

  // Not the bare `refetch`: after live mode the first cached page param is a
  // "prev" cursor, and restarting from it would wipe the list.
  const refresh = React.useCallback(
    () => refreshDataTableQuery(queryClient, dataOptions(search)),
    [queryClient, search],
  );

  const flatData = React.useMemo(
    () => data?.pages?.flatMap((page) => page.data ?? []) ?? [],
    [data?.pages],
  );

  // While live mode is on, the button polls `fetchPreviousPage` for rows
  // newer than the first one, and rows from before the switch are dimmed
  // behind a marker row.
  const liveMode = useLiveMode(flatData);

  const metaPage = getMetaPage(data);
  const meta = metaPage?.meta;
  const facets = meta?.facets;

  // Live polls prepend pages after the meta was counted. Add their rows so
  // the counts in the footer and sheet include them, but only when the meta
  // page is the newest page there was: opened at a `cursor`, the rows above
  // it were already counted.
  const prepended = React.useMemo(() => {
    if (search.cursor) return 0;
    const pages = data?.pages ?? [];
    const metaIndex = metaPage ? pages.indexOf(metaPage) : -1;
    return pages
      .slice(0, Math.max(metaIndex, 0))
      .reduce((sum, page) => sum + (page.data?.length ?? 0), 0);
  }, [data?.pages, metaPage, search.cursor]);

  const defaultColumnFilters = Object.entries(search)
    .filter(([key, value]) => !STATE_KEYS.has(key) && isActive(value))
    .map(([id, value]) => ({ id, value }));

  // Polls only return rows matching the filters, so they add to the
  // unfiltered total only when no filter is active.
  const totalRows =
    meta?.totalRowCount === undefined
      ? undefined
      : meta.totalRowCount +
        (defaultColumnFilters.length === 0 ? prepended : 0);
  const filterRows =
    meta?.filterRowCount === undefined
      ? undefined
      : meta.filterRowCount + prepended;

  const getRowClassName = React.useCallback(
    (row: { original: ColumnSchema }) =>
      cn(
        getLevelRowClassName(row.original.level),
        row.original.date.getTime() <= (liveMode.timestamp ?? -1) &&
          "opacity-50",
      ),
    [liveMode.timestamp],
  );

  const dynamicFilterFields = React.useMemo(
    () => applyFacets(filterFields, facets),
    [facets],
  );

  return (
    <DataTableInfinite
      columns={columns}
      data={flatData}
      totalRows={totalRows}
      filterRows={filterRows}
      totalRowsFetched={flatData.length}
      defaultColumnFilters={defaultColumnFilters}
      defaultColumnSorting={search.sort ? [search.sort] : undefined}
      defaultRowSelection={search.uuid ? { [search.uuid]: true } : undefined}
      defaultColumnVisibility={defaultColumnVisibility}
      filterFields={dynamicFilterFields}
      isFetching={isFetching}
      isLoading={isLoading}
      fetchNextPage={fetchNextPage}
      hasNextPage={hasNextPage}
      fetchPreviousPage={fetchPreviousPage}
      getRowId={(row) => row.uuid}
      getRowClassName={getRowClassName}
      renderLiveRow={(props) => {
        if (!liveMode.timestamp) return null;
        if (props?.row.original.uuid !== liveMode.row?.uuid) return null;
        return <LiveRow />;
      }}
      getFacetedUniqueValues={getFacetedUniqueValues(facets)}
      getFacetedMinMaxValues={getFacetedMinMaxValues(facets)}
      chartSlot={
        <TimelineChart
          data={meta?.chartData ?? []}
          columnId="date"
          series={CHART_SERIES}
          className="-mb-2"
        />
      }
      toolbarActions={[
        <DataTableRefreshButton key="refresh" onClick={refresh} />,
        <LiveButton key="live" fetchPreviousPage={fetchPreviousPage} />,
      ]}
      footerSlot={<Footer />}
      commandSlot={
        <DataTableFilterCommand
          schema={filterSchema.definition}
          tableId="postgres"
        />
      }
      sheetSlot={
        <SheetSlot
          sheetFields={sheetFields}
          totalRows={totalRows ?? 0}
          filterRows={filterRows ?? 0}
          totalRowsFetched={flatData.length}
        />
      }
      tableId="postgres"
    />
  );
}
