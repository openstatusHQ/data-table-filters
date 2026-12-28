"use client";

import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@dtf/registry/components/ui/input-group";
import { Label } from "@dtf/registry/components/ui/label";
import { useDebounce } from "@dtf/registry/hooks/use-debounce";
import { splitOperator } from "@dtf/registry/lib/delimiters";
import { Search } from "lucide-react";
import { useEffect, useState } from "react";
import type { DataTableInputFilterField } from "./types";
import { operatorCaptionClassName, operatorLabel } from "./utils";

// A number column's box holds a number once it has been through the URL or
// the command (`latency:>500`); the box shows it as the text it is typed as.
function getFilter(filterValue: unknown) {
  if (typeof filterValue === "string") return filterValue;
  if (typeof filterValue === "number" && !Number.isNaN(filterValue)) {
    return String(filterValue);
  }
  return null;
}

export function DataTableFilterInput<TData>({
  value: _value,
}: DataTableInputFilterField<TData>) {
  const value = _value as string;
  const { table, columnFilters } = useDataTable();
  const column = table.getColumn(value);
  // The command can set an operator (`host:!api`): the value is then
  // `{ operator, value }`. The box edits the text under the operator and
  // writes it back with the same one.
  const { operator, value: filterValue } = splitOperator(
    columnFilters.find((i) => i.id === value)?.value,
  );
  const filters = getFilter(filterValue);
  const [input, setInput] = useState<string | null>(filters);

  const debouncedInput = useDebounce(input, 500);

  useEffect(() => {
    const newValue = debouncedInput?.trim() === "" ? null : debouncedInput;
    if (debouncedInput === null) return;
    // What the box already shows is the filter: writing it back would turn
    // the number under `>500` into the text "500" without a keystroke.
    if (newValue === filters) return;
    column?.setFilterValue(
      operator && newValue !== null ? { operator, value: newValue } : newValue,
    );
  }, [debouncedInput]);

  useEffect(() => {
    if (debouncedInput?.trim() !== filters) {
      setInput(filters);
    }
  }, [filters]);

  return (
    <div className="grid w-full gap-2">
      <Label htmlFor={value} className="text-muted-foreground sr-only px-2">
        {value}
      </Label>
      {operator ? (
        <p className={operatorCaptionClassName}>{operatorLabel(operator)}</p>
      ) : null}
      <InputGroup className="h-9 shadow-none">
        <InputGroupAddon>
          <Search className="mt-0.5 h-4 w-4" />
        </InputGroupAddon>
        <InputGroupInput
          placeholder="Search"
          name={value}
          id={value}
          value={input || ""}
          onChange={(e) => setInput(e.target.value)}
        />
      </InputGroup>
    </div>
  );
}
