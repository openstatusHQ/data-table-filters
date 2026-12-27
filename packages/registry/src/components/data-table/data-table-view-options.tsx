"use client";

import {
  Sortable,
  SortableDragHandle,
  SortableItem,
} from "@dtf/registry/components/custom/sortable";
import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import { Button } from "@dtf/registry/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@dtf/registry/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@dtf/registry/components/ui/popover";
import { boxRadiusClassName } from "@dtf/registry/lib/style";
import type { DataTableFeatures } from "@dtf/registry/lib/table/features";
import { cn } from "@dtf/registry/lib/utils";
import type { Column, RowData } from "@tanstack/react-table";
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Check,
  GripVertical,
  Settings2,
} from "lucide-react";
import { useMemo, useState } from "react";

export function DataTableViewOptions() {
  const { table, enableColumnOrdering } = useDataTable();
  const [open, setOpen] = useState(false);
  const [drag, setDrag] = useState(false);
  const [search, setSearch] = useState("");

  const columnOrder = table.state.columnOrder;
  // REMINDER: read here, not as `column.getIsPinned()` inside `PinButton`. A
  // column keeps its identity when the pinning changes, so the React Compiler
  // would cache whatever is derived from it behind that method call.
  const columnPinning = table.state.columnPinning;

  const sortedColumns = useMemo(
    () =>
      table.getAllColumns().sort((a, b) => {
        return columnOrder.indexOf(a.id) - columnOrder.indexOf(b.id);
      }),
    [columnOrder, table],
  );

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="icon"
          role="combobox"
          aria-expanded={open}
          className="shadow-none"
        >
          <Settings2 className="h-4 w-4" />
          <span className="sr-only">View</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent side="bottom" align="end" className="w-[200px] p-0">
        <Command>
          <CommandInput
            value={search}
            onValueChange={setSearch}
            placeholder="Search options..."
          />
          <CommandList>
            <CommandEmpty>No option found.</CommandEmpty>
            <CommandGroup>
              <Sortable
                value={sortedColumns.map((c) => ({ id: c.id }))}
                onValueChange={(items) =>
                  table.setColumnOrder(items.map((c) => c.id))
                }
                overlay={
                  <div
                    className={cn("bg-muted/60 h-8 w-full", boxRadiusClassName)}
                  />
                }
                onDragStart={() => setDrag(true)}
                onDragEnd={() => setDrag(false)}
                onDragCancel={() => setDrag(false)}
              >
                {sortedColumns
                  // `getCanHide()` is the single source of truth: columns that
                  // must always render (select) declare `enableHiding: false`
                  // instead of being special-cased here.
                  .filter((column) => column.getCanHide())
                  .map((column) => (
                    <SortableItem key={column.id} value={column.id} asChild>
                      <CommandItem
                        value={column.id}
                        onSelect={() =>
                          column.toggleVisibility(!column.getIsVisible())
                        }
                        className={"capitalize"}
                        disabled={drag}
                      >
                        <div
                          className={cn(
                            "border-input flex h-4 w-4 items-center justify-center rounded-sm border",
                            column.getIsVisible()
                              ? "bg-primary text-primary-foreground"
                              : "opacity-50 [&_svg]:invisible",
                          )}
                        >
                          <Check className={cn("text-background size-3")} />
                        </div>
                        <span className="truncate">
                          {column.columnDef.meta?.label || column.id}
                        </span>
                        <span data-slot="command-shortcut" className="hidden" />
                        {column.getCanPin() ? (
                          <div className="ml-auto flex items-center gap-1">
                            <PinButton
                              column={column}
                              position="start"
                              // `?.` as in the column header: a table state
                              // without pinning renders the buttons unpressed.
                              pinned={
                                !!columnPinning?.start.includes(column.id)
                              }
                            />
                            <PinButton
                              column={column}
                              position="end"
                              pinned={!!columnPinning?.end.includes(column.id)}
                            />
                          </div>
                        ) : null}
                        {enableColumnOrdering && !search ? (
                          <SortableDragHandle
                            variant="ghost"
                            size="icon"
                            className={cn(
                              "text-muted-foreground hover:text-foreground focus:bg-muted focus:text-foreground size-5",
                              !column.getCanPin() && "ml-auto",
                            )}
                          >
                            <GripVertical
                              className="size-4"
                              aria-hidden="true"
                            />
                          </SortableDragHandle>
                        ) : null}
                      </CommandItem>
                    </SortableItem>
                  ))}
              </Sortable>
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Pins a column to one edge, or unpins it when it already sits there. The only
 * write is `column.pin()`, so any other control (a column header menu) pins
 * through the same call.
 */
function PinButton<TData extends RowData>({
  column,
  position,
  pinned,
}: {
  column: Column<DataTableFeatures, TData>;
  position: "start" | "end";
  /** Whether the column is pinned to `position` right now. */
  pinned: boolean;
}) {
  const side = position === "start" ? "left" : "right";
  const Icon = position === "start" ? ArrowLeftToLine : ArrowRightToLine;

  return (
    <Button
      variant="ghost"
      size="icon"
      // One fixed name; `aria-pressed` says whether it is on.
      aria-pressed={pinned}
      aria-label={`Pin ${column.columnDef.meta?.label || column.id} to the ${side}`}
      className={cn(
        "hover:text-foreground focus-visible:bg-muted focus-visible:text-foreground size-5",
        // The row is 32px tall and the next control starts 4px away: the hit
        // area takes the full row height and half of each gap, no more.
        "relative before:absolute before:-inset-x-0.5 before:-inset-y-1.5",
        pinned ? "text-foreground bg-muted" : "text-muted-foreground/60",
      )}
      // The row itself toggles visibility on click and on Enter (cmdk listens
      // for both on the way up), so neither may leave the button.
      onClick={(event) => {
        event.stopPropagation();
        column.pin(pinned ? false : position);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.stopPropagation();
      }}
    >
      <Icon className="size-3.5" aria-hidden="true" />
    </Button>
  );
}
