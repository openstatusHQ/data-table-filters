"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@dtf/registry/components/custom/accordion";
import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { OPERATOR_PREFIXES, splitOperator } from "@dtf/registry/lib/delimiters";
import * as React from "react";
import { DataTableFilterCheckbox } from "./data-table-filter-checkbox";
import { DataTableFilterInput } from "./data-table-filter-input";
import { DataTableFilterResetButton } from "./data-table-filter-reset-button";
import { DataTableFilterSlider } from "./data-table-filter-slider";
import { DataTableFilterTimerange } from "./data-table-filter-timerange";
import { operatorLabel } from "./utils";

// FIXME: use @container (especially for the slider element) to restructure elements

// TODO: only pass the columns to generate the filters!
// https://tanstack.com/table/latest/docs/framework/react/examples/filters

// Pluggable filter registry — extend by adding entries
export const FILTER_COMPONENTS: Record<string, React.ComponentType<any>> = {
  checkbox: DataTableFilterCheckbox,
  input: DataTableFilterInput,
  slider: DataTableFilterSlider,
  timerange: DataTableFilterTimerange,
};

/**
 * The operator a filter carries (`level:!error`, `latency:>=500`), as the
 * symbol the command writes it with, in a chip beside the filter's label.
 *
 * In the title row and not above the control, where it was a line that came
 * and went with the operator and pushed the control down: this row is always
 * there, so nothing moves, and a collapsed filter still shows it. The words
 * ("is not") are the chip's name for assistive technology and its tooltip.
 */
export function DataTableFilterOperator({ value }: { value: string }) {
  const { columnFilters } = useDataTable();
  const { operator } = splitOperator(
    columnFilters.find((filter) => filter.id === value)?.value,
  );
  if (!operator) return null;

  return (
    <span
      data-slot="filter-operator"
      title={operatorLabel(operator)}
      // `rounded-sm`, as the checkbox and the level mark beside it: at 16px
      // the box radius of the badge would nearly make this a circle.
      className="bg-muted text-foreground inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded-sm px-1 font-mono text-[10px] leading-none font-normal"
    >
      <span aria-hidden="true">{OPERATOR_PREFIXES[operator]}</span>
      <span className="sr-only">{operatorLabel(operator)}</span>
    </span>
  );
}

export function DataTableFilterControls() {
  const { filterFields } = useDataTable();
  const [isMounted, setIsMounted] = React.useState(false);

  React.useEffect(() => {
    const timer = setTimeout(() => setIsMounted(true), 0);
    return () => clearTimeout(timer);
  }, []);

  return (
    <Accordion
      type="multiple"
      className={
        isMounted
          ? undefined
          : "[&_[data-slot=accordion-content]]:!animate-none"
      }
      defaultValue={filterFields
        ?.filter(({ defaultOpen }) => defaultOpen)
        ?.map(({ value }) => value as string)}
    >
      {filterFields?.map((field) => {
        const value = field.value as string;
        const FilterComponent = FILTER_COMPONENTS[field.type];
        if (!FilterComponent) return null;
        return (
          // REMINDER: -mx-2 lets the border-b span the full sidebar width despite the parent p-2; px-2 keeps the content aligned
          <AccordionItem key={value} value={value} className="-mx-2 px-2">
            <AccordionTrigger className="data-[state=closed]:text-muted-foreground data-[state=open]:text-foreground focus-within:data-[state=closed]:text-foreground hover:data-[state=closed]:text-foreground w-full items-center gap-2 px-2 py-0 hover:no-underline">
              <div className="flex w-full items-center justify-between gap-2 truncate py-3 pr-2">
                <div className="flex items-center gap-2 truncate">
                  <p className="text-sm font-medium">{field.label}</p>
                  {value !== field.label.toLowerCase() &&
                  !field.commandDisabled ? (
                    <p className="text-muted-foreground mt-px truncate font-mono text-[10px]">
                      {value}
                    </p>
                  ) : null}
                  <DataTableFilterOperator value={value} />
                </div>
                <DataTableFilterResetButton {...field} />
              </div>
            </AccordionTrigger>
            <AccordionContent>
              {/* REMINDER: avoid the focus state to be cut due to overflow-hidden */}
              {/* REMINDER: need to move within here because of accordion height animation */}
              <div className="p-1">
                <FilterComponent {...field} />
              </div>
            </AccordionContent>
          </AccordionItem>
        );
      })}
    </Accordion>
  );
}
