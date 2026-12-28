"use client";

import { Slider } from "@dtf/registry/components/custom/slider";
import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@dtf/registry/components/ui/input-group";
import { Label } from "@dtf/registry/components/ui/label";
import { useDebounce } from "@dtf/registry/hooks/use-debounce";
import {
  splitOperator,
  type FilterOperator,
} from "@dtf/registry/lib/delimiters";
import { isArrayOfNumbers } from "@dtf/registry/lib/is-array";
import { useEffect, useMemo, useState } from "react";
import type { DataTableSliderFilterField } from "./types";
import { operatorLabel } from "./utils";

function getFilter(filterValue: unknown) {
  return typeof filterValue === "number"
    ? [filterValue, filterValue]
    : Array.isArray(filterValue) && isArrayOfNumbers(filterValue)
      ? filterValue.length === 1
        ? [filterValue[0], filterValue[0]]
        : filterValue
      : null;
}

/**
 * A comparison from the command (`latency:>=500`) as the range the handles
 * show: from the number to the top for `>` and `>=`, from the bottom to it for
 * `<` and `<=`. Display only: nothing is written until a handle moves, and
 * then it is a plain range.
 */
function getComparisonRange(
  operator: FilterOperator,
  bound: unknown,
  min: number,
  max: number,
) {
  if (typeof bound !== "number") return null;
  // The number can lie outside what the rows hold (`<=500` where the lowest
  // is 603): the range then starts or ends at it instead of running backwards.
  if (operator === "gt" || operator === "gte") {
    return [bound, Math.max(bound, max)];
  }
  if (operator === "lt" || operator === "lte") {
    return [Math.min(bound, min), bound];
  }
  return null;
}

// TODO: discuss if we even need the `defaultMin` and `defaultMax`
export function DataTableFilterSlider<TData>({
  value: _value,
  min: defaultMin,
  max: defaultMax,
  unit,
}: DataTableSliderFilterField<TData>) {
  const value = _value as string;
  const { table, columnFilters, getFacetedMinMaxValues } = useDataTable();
  const column = table.getColumn(value);
  const { operator, value: filterValue } = splitOperator(
    columnFilters.find((i) => i.id === value)?.value,
  );
  const [min, max] = getFacetedMinMaxValues?.(table, value) ||
    column?.getFacetedMinMaxValues() || [defaultMin, defaultMax];
  // `{ operator: "gte", value: [500] }` from the URL and the command, a bare
  // number from anywhere else.
  const bound = Array.isArray(filterValue) ? filterValue[0] : filterValue;
  const filters = useMemo(
    () =>
      operator
        ? getComparisonRange(operator, bound, min, max)
        : getFilter(filterValue),
    [operator, bound, min, max, filterValue],
  );
  const [input, setInput] = useState<number[] | null>(filters);

  const debouncedInput = useDebounce(input, 500);

  useEffect(() => {
    if (debouncedInput?.length === 2) {
      // The range shown for a comparison is not the filter: writing it back
      // would turn `>=500` into `500-<max>` without anyone touching a handle.
      if (
        operator &&
        debouncedInput[0] === filters?.[0] &&
        debouncedInput[1] === filters?.[1]
      ) {
        return;
      }
      column?.setFilterValue(debouncedInput);
    }
  }, [debouncedInput]);

  useEffect(() => {
    // The filter changed somewhere else (the command, the URL on "back"):
    // show it. Compared with the debounced input, which is what this slider
    // last wrote, so its own write coming back does not move a handle that
    // is still being dragged.
    //
    // Regression: nothing happened while the slider was untouched, so an open
    // one kept showing the full range under `latency:>=900`.
    if (!filters) {
      setInput(null);
    } else if (
      debouncedInput?.length !== 2 ||
      debouncedInput[0] !== filters[0] ||
      debouncedInput[1] !== filters[1]
    ) {
      setInput(filters);
    }
  }, [filters]);

  return (
    <div
      className="grid gap-2"
      // The range drawn for a comparison is not the filter: the operator
      // names the group, so "Min. 500" is read under "is at least".
      role={operator ? "group" : undefined}
      aria-label={operator ? operatorLabel(operator) : undefined}
    >
      <div className="flex items-center gap-4">
        <div className="grid w-full gap-1.5">
          <Label
            htmlFor={`min-${value}`}
            className="text-muted-foreground px-2"
          >
            Min.
          </Label>
          <InputGroup className="mb-2 h-9 font-mono shadow-none">
            <InputGroupInput
              placeholder="from"
              type="number"
              name={`min-${value}`}
              id={`min-${value}`}
              value={`${input?.[0] ?? min}`}
              min={min}
              max={max}
              onChange={(e) =>
                setInput((prev) => [Number(e.target.value), prev?.[1] || max])
              }
            />
            {unit ? (
              <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
        <div className="grid w-full gap-1.5">
          <Label
            htmlFor={`max-${value}`}
            className="text-muted-foreground px-2"
          >
            Max.
          </Label>
          <InputGroup className="mb-2 h-9 font-mono shadow-none">
            <InputGroupInput
              placeholder="to"
              type="number"
              name={`max-${value}`}
              id={`max-${value}`}
              value={`${input?.[1] ?? max}`}
              min={min}
              max={max}
              onChange={(e) =>
                setInput((prev) => [prev?.[0] || min, Number(e.target.value)])
              }
            />
            {unit ? (
              <InputGroupAddon align="inline-end">{unit}</InputGroupAddon>
            ) : null}
          </InputGroup>
        </div>
      </div>
      <Slider
        min={min}
        max={max}
        value={input?.length === 2 ? input : [min, max]}
        onValueChange={(values) => setInput(values)}
      />
    </div>
  );
}
