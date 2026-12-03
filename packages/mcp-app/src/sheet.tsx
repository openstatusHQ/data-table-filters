import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { MemoizedDataTableSheetContent } from "@dtf/registry/components/data-table/data-table-sheet/data-table-sheet-content";
import { DataTableSheetDetails } from "@dtf/registry/components/data-table/data-table-sheet/data-table-sheet-details";
import type { SheetField } from "@dtf/registry/components/data-table/types";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import {
  createRowAccessors,
  type TableManifest,
} from "@dtf/registry/lib/table-schema";
import * as React from "react";

type Row = Record<string, unknown>;

/** The row a person clicked, with every field the manifest describes. */
export function RowSheet({
  fields,
  manifest,
}: {
  fields: SheetField<Row>[];
  manifest: TableManifest;
}) {
  const { table, rowSelection, isLoading, filterFields } = useDataTable<
    Row,
    unknown
  >();
  // With a select column a row click writes the detail row to `uuid` and
  // `rowSelection` is the checkbox set; without one, the selection is the row.
  const uuid = useFilterState((state) => state.uuid) as
    | string
    | null
    | undefined;
  const isMultiSelect = !!table.options.enableMultiRowSelection;
  const selectedRowKey = isMultiSelect
    ? (uuid ?? undefined)
    : Object.keys(rowSelection)?.[0];
  const selectedRow = React.useMemo(() => {
    if (isLoading && !selectedRowKey) return undefined;
    return table
      .getCoreRowModel()
      .flatRows.find((row) => row.id === selectedRowKey);
  }, [selectedRowKey, isLoading, table]);

  const accessors = React.useMemo(
    () => createRowAccessors<Row>(manifest),
    [manifest],
  );
  const title = selectedRow
    ? (accessors.getRowLabel?.(selectedRow.original) ??
      accessors.getRowId(selectedRow.original))
    : undefined;

  return (
    <DataTableSheetDetails title={title} titleClassName="font-mono">
      <MemoizedDataTableSheetContent
        table={table}
        data={selectedRow?.original}
        filterFields={filterFields}
        fields={fields}
      />
    </DataTableSheetDetails>
  );
}
