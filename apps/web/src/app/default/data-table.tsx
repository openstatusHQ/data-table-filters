"use client";

import { DataTablePagination } from "@/components/data-table/data-table-pagination";
import { cn } from "@/lib/utils";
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
import { DataTableFilterCommand } from "@dtf/registry/components/data-table/data-table-filter-command";
import { DataTableFilterControls } from "@dtf/registry/components/data-table/data-table-filter-controls";
import { DataTableProvider } from "@dtf/registry/components/data-table/data-table-provider";
import { DataTableToolbar } from "@dtf/registry/components/data-table/data-table-toolbar";
import type { DataTableFilterField } from "@dtf/registry/components/data-table/types";
import { useLocalStorage } from "@dtf/registry/hooks/use-local-storage";
import { getColumnVisibilityKey } from "@dtf/registry/lib/constants/local-storage";
import {
  dataTableFeatures,
  type DataTableFeatures,
} from "@dtf/registry/lib/table/features";
import { useControls } from "@dtf/registry/providers/controls";
import type {
  ColumnDef,
  ColumnFiltersState,
  ColumnVisibilityState,
  PaginationState,
  RowData,
  SortingState,
} from "@tanstack/react-table";
import { flexRender, useTable } from "@tanstack/react-table";
import * as React from "react";
import { filterSchema } from "./schema";

export interface DataTableProps<TData extends RowData> {
  columns: ColumnDef<DataTableFeatures, TData>[];
  data: TData[];
  defaultColumnFilters?: ColumnFiltersState;
  // TODO: add sortingColumnFilters
  filterFields?: DataTableFilterField<TData>[];
  tableId?: string;
}

export function DataTable<TData extends RowData>({
  columns,
  data,
  defaultColumnFilters = [],
  filterFields = [],
  tableId = "default",
}: DataTableProps<TData>) {
  const [columnFilters, setColumnFilters] =
    React.useState<ColumnFiltersState>(defaultColumnFilters);
  const [sorting, setSorting] = React.useState<SortingState>([]);
  const [pagination, setPagination] = React.useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const [columnVisibility, setColumnVisibility] =
    useLocalStorage<ColumnVisibilityState>(getColumnVisibilityKey(tableId), {});

  // Reset pagination when filters change to avoid showing empty pages
  React.useEffect(() => {
    setPagination((prev) => ({ ...prev, pageIndex: 0 }));
  }, [columnFilters]);

  // REMINDER: memoized because v9's `useTable` returns a new table object
  // whenever the options object changes identity, and `DataTableProvider`
  // memoizes its context value on that — see `data-table-infinite.tsx`.
  const tableOptions = React.useMemo(
    () => ({
      // Row models and the array-flattening `facetedUniqueValues` factory are
      // registered once on the shared feature set — see `lib/table/features.ts`.
      // v8 needed a bespoke flattening wrapper here; v9 puts it in a slot.
      features: dataTableFeatures,
      data,
      columns,
      state: { columnFilters, sorting, columnVisibility, pagination },
      onColumnVisibilityChange: setColumnVisibility,
      onColumnFiltersChange: setColumnFilters,
      onSortingChange: setSorting,
      onPaginationChange: setPagination,
      // This table has no pinned columns. The feature comes with the shared
      // feature set, so it is switched off: `getCanPin()` is false, and the
      // header menu and the view options offer no pinning.
      enableColumnPinning: false,
      // Enable global filtering support
      enableFilters: true,
      enableColumnFilters: true,
    }),
    [
      data,
      columns,
      columnFilters,
      sorting,
      columnVisibility,
      pagination,
      setColumnVisibility,
    ],
  );

  const table = useTable(tableOptions);

  return (
    <DataTableProvider
      table={table}
      columns={columns}
      filterFields={filterFields}
      columnFilters={columnFilters}
      sorting={sorting}
      pagination={pagination}
    >
      <div
        className={cn(
          "flex h-full w-full flex-col sm:flex-row",
          "sm:[--controls-width:13rem] md:[--controls-width:16rem]",
        )}
      >
        <FilterPanel>
          <DataTableFilterControls />
        </FilterPanel>
        <div
          className={cn(
            "flex max-w-full flex-1 flex-col gap-4 overflow-hidden p-1",
            "sm:group-data-[expanded=true]/controls:ml-3",
            "transition-[margin] duration-200 ease-linear motion-reduce:transition-none",
          )}
        >
          <DataTableFilterCommand
            schema={filterSchema.definition}
            tableId="default"
          />
          <DataTableToolbar />
          <div className="rounded-md border">
            <Table>
              <TableHeader className="bg-muted/50">
                {table.getHeaderGroups().map((headerGroup) => (
                  <TableRow
                    key={headerGroup.id}
                    className="hover:bg-transparent"
                  >
                    {headerGroup.headers.map((header) => {
                      return (
                        <TableHead
                          key={header.id}
                          className={columnHeaderCellClassName}
                        >
                          {header.isPlaceholder ? null : typeof header.column
                              .columnDef.header === "string" ? (
                            // A plain label gets the column menu too (without sorting).
                            <DataTableColumnHeader
                              column={header.column}
                              title={header.column.columnDef.header}
                              plainLabel
                            />
                          ) : (
                            flexRender(
                              header.column.columnDef.header,
                              header.getContext(),
                            )
                          )}
                        </TableHead>
                      );
                    })}
                  </TableRow>
                ))}
              </TableHeader>
              <TableBody>
                {table.getRowModel().rows?.length ? (
                  table.getRowModel().rows.map((row) => (
                    <TableRow
                      key={row.id}
                      data-state={row.getIsSelected() && "selected"}
                    >
                      {row.getVisibleCells().map((cell) => (
                        <TableCell key={cell.id}>
                          {flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          )}
                        </TableCell>
                      ))}
                    </TableRow>
                  ))
                ) : (
                  <TableRow>
                    <TableCell
                      colSpan={columns.length}
                      className="h-24 text-center"
                    >
                      No results.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
          <DataTablePagination />
        </div>
      </div>
    </DataTableProvider>
  );
}

/**
 * Same width transition as the infinite table's FilterPanel: `display` can't
 * be animated, so the outer box collapses to `w-0` while the inner wrapper
 * keeps its width and the content slides out of view.
 */
function FilterPanel({ children }: { children: React.ReactNode }) {
  const { open } = useControls();

  return (
    <div
      // Collapsed is `w-0`, not `hidden`, so the filters stay in the DOM and
      // would remain focusable without `inert`.
      inert={!open}
      className={cn(
        "hidden w-full sm:block sm:w-(--controls-width) sm:shrink-0 sm:self-start",
        "sm:group-data-[expanded=false]/controls:w-0",
        "overflow-hidden transition-[width] duration-200 ease-linear motion-reduce:transition-none",
      )}
    >
      <div className="w-full p-1 sm:w-(--controls-width)">{children}</div>
    </div>
  );
}
