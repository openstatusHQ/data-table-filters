"use client";

import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { Button } from "@dtf/registry/components/ui/button";
import { splitOperator } from "@dtf/registry/lib/delimiters";
import { X } from "lucide-react";
import type { DataTableFilterField } from "./types";

export function DataTableFilterResetButton<TData>({
  value: _value,
}: DataTableFilterField<TData>) {
  const { columnFilters, table } = useDataTable();
  const value = _value as string;
  const column = table.getColumn(value);
  // The values under an operator are what is counted: `level:!error,warn`
  // is two, as `level:error,warn` is. The `{ operator, value }` around them
  // is not an array, and used to count as one whatever it held.
  const { value: filterValue } = splitOperator(
    columnFilters.find((f) => f.id === value)?.value,
  );

  // TODO: check if we could useMemo
  // Absent, not falsy: `latency:>=0` is a filter, and its `0` is one value.
  const filters =
    filterValue === undefined || filterValue === null || filterValue === ""
      ? []
      : Array.isArray(filterValue)
        ? filterValue
        : [filterValue];

  if (filters.length === 0) return null;

  return (
    <Button
      variant="outline"
      className="h-5 gap-1 px-1.5! py-1! font-mono text-[10px] shadow-none"
      onClick={(e) => {
        e.stopPropagation();
        column?.setFilterValue(undefined);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.code === "Enter") {
          column?.setFilterValue(undefined);
        }
      }}
      asChild
    >
      {/* REMINDER: `AccordionTrigger` is also a button(!) and we get Hydration error when rendering button within button */}
      <div role="button" tabIndex={0}>
        <span>{filters.length}</span>
        <X className="text-muted-foreground ml-1! size-2.5!" />
      </div>
    </Button>
  );
}
