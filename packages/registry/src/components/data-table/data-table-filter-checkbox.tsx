"use client";

import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { Checkbox } from "@dtf/registry/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@dtf/registry/components/ui/input-group";
import { Label } from "@dtf/registry/components/ui/label";
import { Skeleton } from "@dtf/registry/components/ui/skeleton";
import { splitOperator } from "@dtf/registry/lib/delimiters";
import { formatCompactNumber } from "@dtf/registry/lib/format";
import {
  boxRadiusClassName,
  boxSurfaceClassName,
} from "@dtf/registry/lib/style";
import { cn } from "@dtf/registry/lib/utils";
import { Search } from "lucide-react";
import { useState } from "react";
import type { DataTableCheckboxFilterField } from "./types";
import { operatorCaptionClassName, operatorLabel } from "./utils";

export function DataTableFilterCheckbox<TData>({
  value: _value,
  options,
  component,
}: DataTableCheckboxFilterField<TData>) {
  const value = _value as string;
  const [inputValue, setInputValue] = useState("");
  const { table, columnFilters, isLoading, getFacetedUniqueValues } =
    useDataTable();
  const column = table.getColumn(value);
  // REMINDER: avoid using column?.getFilterValue()
  const filterValue = columnFilters.find((i) => i.id === value)?.value;
  const facetedValue =
    getFacetedUniqueValues?.(table, value) || column?.getFacetedUniqueValues();

  const Component = component;

  // filter out the options based on the input value
  const filterOptions = options?.filter(
    (option) =>
      inputValue === "" ||
      option.label.toLowerCase().includes(inputValue.toLowerCase()),
  );

  // The command can negate the filter (`level:!error`): the value is then
  // `{ operator, value }`. The boxes show the values under the operator, and
  // toggling one keeps it.
  const { operator, value: plainValue } = splitOperator(filterValue);

  // CHECK: it could be filterValue or searchValue
  const filters = plainValue
    ? Array.isArray(plainValue)
      ? plainValue
      : [plainValue]
    : [];

  const setFilters = (next: unknown[]) =>
    column?.setFilterValue(
      next.length ? (operator ? { operator, value: next } : next) : undefined,
    );

  // REMINDER: if no options are defined, while fetching data, we should show a skeleton
  if (isLoading && !filterOptions?.length)
    return (
      <div className={cn("grid divide-y border", boxSurfaceClassName)}>
        {Array.from({ length: 3 }).map((_, index) => (
          <div
            key={index}
            className="flex items-center justify-between gap-2 px-2 py-2.5"
          >
            <Skeleton className="h-4 w-4" />
            <Skeleton className="h-4 w-full" />
          </div>
        ))}
      </div>
    );

  return (
    <div className="grid gap-2">
      {options && options.length > 4 ? (
        <InputGroup className="h-9 shadow-none">
          <InputGroupAddon>
            <Search className="mt-0.5 h-4 w-4" />
          </InputGroupAddon>
          <InputGroupInput
            placeholder="Search"
            value={inputValue}
            onChange={(e) => setInputValue(e.target.value)}
          />
        </InputGroup>
      ) : null}
      {operator ? (
        <p className={operatorCaptionClassName}>{operatorLabel(operator)}</p>
      ) : null}
      {/* FIXME: due to the added max-h and overflow-y-auto, the hover state and border is laying on top of the scroll bar */}
      <div
        className={cn(
          "max-h-[200px] overflow-y-auto border empty:border-none",
          boxSurfaceClassName,
        )}
      >
        {filterOptions
          // TODO: we shoudn't sort the options here, instead filterOptions should be sorted by default
          // .sort((a, b) => a.label.localeCompare(b.label))
          ?.map((option, index) => {
            const checked = filters.includes(option.value);

            return (
              <div
                key={String(option.value)}
                className={cn(
                  "group hover:bg-accent/50 relative flex items-center space-x-2 px-2 py-2.5",
                  // Where "only" always shows (no hover), it gets its own
                  // room at the end instead of lying over the count.
                  "[@media(hover:none)]:pr-12",
                  index !== filterOptions.length - 1 ? "border-b" : undefined,
                )}
              >
                <Checkbox
                  id={`${value}-${option.value}`}
                  checked={checked}
                  onCheckedChange={(checked) => {
                    setFilters(
                      checked
                        ? [...filters, option.value]
                        : filters.filter((value) => option.value !== value),
                    );
                  }}
                />
                <Label
                  htmlFor={`${value}-${option.value}`}
                  className="text-foreground/70 group-hover:text-accent-foreground flex w-full items-center justify-center gap-1 truncate"
                >
                  {Component ? (
                    <Component {...option} options={options} />
                  ) : (
                    <span className="truncate font-normal">{option.label}</span>
                  )}
                  {/*
                    The count gives its place to "only" while that shows:
                    it hides, so no count is too wide to be covered. The swap
                    is instant: a cross-fade would show both at once.
                    Not where there is no hover: there "only" has its own
                    room at the end of the row, and both stay.
                  */}
                  <span
                    className={cn(
                      "ml-auto flex items-center justify-center font-mono text-xs",
                      "[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-has-[button:focus-visible]:opacity-0",
                    )}
                  >
                    {isLoading ? (
                      <Skeleton className="h-4 w-4" />
                    ) : facetedValue?.has(option.value) ? (
                      formatCompactNumber(facetedValue.get(option.value) || 0)
                    ) : null}
                  </span>
                  <button
                    type="button"
                    onClick={() => setFilters([option.value])}
                    // Hidden with opacity, not `display`, so it can take focus
                    // and nothing moves when it shows.
                    className={cn(
                      "text-muted-foreground hover:text-foreground absolute inset-y-0 right-0 font-normal opacity-0",
                      "group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100",
                      "focus-visible:ring-ring/50 transition-[color,box-shadow] duration-150 ease-out outline-none focus-visible:ring-[3px] focus-visible:ring-inset motion-reduce:transition-none",
                      boxRadiusClassName,
                    )}
                  >
                    <span className="px-2">only</span>
                  </button>
                </Label>
              </div>
            );
          })}
      </div>
    </div>
  );
}
