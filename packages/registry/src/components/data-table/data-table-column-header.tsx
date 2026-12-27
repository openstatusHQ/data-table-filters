"use client";

import { DataTableContext } from "@dtf/registry/components/data-table/data-table-provider";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@dtf/registry/components/ui/dropdown-menu";
import { boxRadiusClassName } from "@dtf/registry/lib/style";
import type { DataTableFeatures } from "@dtf/registry/lib/table/features";
import { cn } from "@dtf/registry/lib/utils";
import type { Column, RowData } from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  EllipsisVertical,
  EyeOff,
  PinOff,
  X,
} from "lucide-react";
import { Fragment, useContext, useState } from "react";

/**
 * Fades the end of the title out, under the menu trigger, in each state the
 * trigger shows in. Whole class names, since Tailwind does not see built ones.
 */
const TITLE_MASK =
  "[mask-image:linear-gradient(to_left,transparent_16px,black_28px)]";
const TITLE_FADE = cn(
  "group-hover/column-header:[mask-image:linear-gradient(to_left,transparent_16px,black_28px)]",
  "group-has-[[data-column-menu]:focus-visible]/column-header:[mask-image:linear-gradient(to_left,transparent_16px,black_28px)]",
  "[@media(hover:none)]:[mask-image:linear-gradient(to_left,transparent_16px,black_28px)]",
);

/**
 * For the `<th>` around a `DataTableColumnHeader`: tints the whole cell while
 * the pointer is over a header that does something (sorts, or has a menu) and
 * while its menu is open. On the cell, not on the controls inside it, so the
 * tint is the cell's box: edge to edge, square.
 *
 * Opaque on purpose. A pinned header paints its row's colour through
 * `columnPinningClassName`; an opaque tint looks the same on it as on an
 * unpinned one, where a translucent one would not stack the same way.
 */
export const columnHeaderCellClassName = cn(
  "transition-[background-color] duration-150 ease-out motion-reduce:transition-none",
  "[@media(hover:hover)]:has-[[data-column-header]]:hover:bg-muted",
  "has-[[data-column-menu][data-state=open]]:bg-muted",
);

interface DataTableColumnHeaderProps<TData extends RowData, TValue> {
  column: Column<DataTableFeatures, TData, TValue>;
  title: string;
  /**
   * Keeps the label as plain text and leaves sorting out of the menu, for a
   * column whose `header` is a string: its author offered no sort control, and
   * `getCanSort()` is true by default.
   */
  plainLabel?: boolean;
  /** For the label: the sort button, or the plain text. */
  className?: string;
}

export function DataTableColumnHeader<TData extends RowData, TValue>({
  column,
  title,
  plainLabel = false,
  className,
}: DataTableColumnHeaderProps<TData, TValue>) {
  // Optional on purpose: the header also renders in a table that has no
  // `DataTableProvider`.
  const context = useContext(DataTableContext);
  const [open, setOpen] = useState(false);

  // REMINDER: read here, as values that change, and not as
  // `column.getIsSorted()` / `getIsPinned()` further down. A column keeps its
  // identity when its state changes, so the React Compiler would cache
  // whatever is derived from it behind those calls. The provider's `table` is
  // a new object on every state change, which is what re-renders this.
  const state = context?.table.state ?? column.table.store.state;
  const sorting = state.sorting ?? [];
  const sortPosition = sorting.findIndex((sort) => sort.id === column.id);
  const sorted =
    sortPosition === -1 ? false : sorting[sortPosition]?.desc ? "desc" : "asc";
  // The position is only worth showing once there is an order to tell apart.
  const sortIndex = sorting.length > 1 ? sortPosition : -1;
  const pinned = state.columnPinning?.start.includes(column.id)
    ? "start"
    : state.columnPinning?.end.includes(column.id)
      ? "end"
      : false;

  const canSort = !plainLabel && column.getCanSort();
  const canPin = column.getCanPin();
  const canHide = column.getCanHide();
  const hasMenu = canSort || canPin || canHide;
  // The menu trigger is laid over the end of the title (see below). While it
  // shows, the title fades out under it, so no background has to match the
  // header's and the text does not show through the icon.
  const titleClassName = cn(
    hasMenu && [
      "min-w-0 flex-1 truncate text-start",
      TITLE_FADE,
      open && TITLE_MASK,
    ],
  );

  const label = canSort ? (
    <button
      type="button"
      onClick={(event) => {
        // Shift+click adds the column to the current sort (or toggles/removes
        // it there) where the table sorts by more than one column; a plain
        // click replaces the sort with this column.
        column.toggleSorting(undefined, event.shiftKey);
      }}
      className={cn(
        "flex h-7 w-full items-center justify-between gap-2 text-sm font-medium whitespace-nowrap outline-none",
        "[@media(hover:hover)]:hover:text-accent-foreground",
        "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
        // The whole header cell sorts, not only the row of text: the hit
        // area grows over the cell's padding (`TableHead`: `px-2`, and the
        // 6px its `h-10` leaves above and below this `h-7`).
        "relative before:absolute before:-inset-x-2 before:-inset-y-1.5",
        boxRadiusClassName,
        hasMenu && "min-w-0 flex-1",
        className,
      )}
    >
      <span className={cn("truncate", titleClassName)}>{title}</span>
      <span className="flex shrink-0 items-center gap-1">
        {sortIndex !== -1 ? (
          <span
            data-sort-index
            className="text-muted-foreground font-mono text-[10px] leading-none tabular-nums"
          >
            {sortIndex + 1}
          </span>
        ) : null}
        <span className="flex flex-col">
          <ChevronUp
            className={cn(
              "-mb-0.5 size-3",
              sorted === "asc"
                ? "text-accent-foreground"
                : "text-muted-foreground",
            )}
          />
          <ChevronDown
            className={cn(
              "-mt-0.5 size-3",
              sorted === "desc"
                ? "text-accent-foreground"
                : "text-muted-foreground",
            )}
          />
        </span>
      </span>
    </button>
  ) : (
    <div className={cn(titleClassName, className)}>{title}</div>
  );

  if (!hasMenu) return label;

  const sections = [
    canSort ? (
      <DropdownMenuGroup key="sort">
        <DropdownMenuItem
          disabled={sorted === "asc" && sorting.length === 1}
          onSelect={() => column.toggleSorting(false, false)}
        >
          <ArrowUp aria-hidden="true" />
          Sort ascending
        </DropdownMenuItem>
        <DropdownMenuItem
          disabled={sorted === "desc" && sorting.length === 1}
          onSelect={() => column.toggleSorting(true, false)}
        >
          <ArrowDown aria-hidden="true" />
          Sort descending
        </DropdownMenuItem>
        {sorted ? (
          <DropdownMenuItem onSelect={() => column.clearSorting()}>
            <X aria-hidden="true" />
            Clear sort
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuGroup>
    ) : null,
    canPin ? (
      <DropdownMenuGroup key="pin">
        {pinned !== "start" ? (
          <DropdownMenuItem onSelect={() => column.pin("start")}>
            <ArrowLeftToLine aria-hidden="true" />
            Pin left
          </DropdownMenuItem>
        ) : null}
        {pinned !== "end" ? (
          <DropdownMenuItem onSelect={() => column.pin("end")}>
            <ArrowRightToLine aria-hidden="true" />
            Pin right
          </DropdownMenuItem>
        ) : null}
        {pinned ? (
          <DropdownMenuItem onSelect={() => column.pin(false)}>
            <PinOff aria-hidden="true" />
            Unpin
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuGroup>
    ) : null,
    canHide ? (
      <DropdownMenuGroup key="hide">
        <DropdownMenuItem onSelect={() => column.toggleVisibility(false)}>
          <EyeOff aria-hidden="true" />
          Hide column
        </DropdownMenuItem>
      </DropdownMenuGroup>
    ) : null,
  ].filter((section) => section !== null);

  return (
    <div
      // Read by `columnHeaderCellClassName` on the `<th>`.
      data-column-header
      className="group/column-header relative flex items-center"
      // Right-click opens the same menu, anchored to the trigger.
      onContextMenu={(event) => {
        // React events bubble through portals: a right-click inside the open
        // menu is not one on the header.
        if (!event.currentTarget.contains(event.target as Node)) return;
        event.preventDefault();
        setOpen(true);
      }}
    >
      {label}
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          {/*
            Out of the flow, over the end of the title and left of the sort
            arrows: it takes no width, so a narrow column keeps its whole
            label, and showing it neither moves the label nor changes the
            header height. Hidden with opacity, not `display`, so it stays
            focusable. The hit area grows to the left and vertically only: the
            sort arrows and the column resize handle sit to the right. Where
            there is no hover it always shows and is tapped, so it grows to
            44px there; the rest of the cell still sorts.
          */}
          <button
            type="button"
            aria-label={`Column options for ${title}`}
            data-column-menu
            // Neither may reach the header cell: a click there must not sort,
            // resize or start a drag.
            onClick={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
            onTouchStart={(event) => event.stopPropagation()}
            className={cn(
              "text-muted-foreground absolute top-1/2 flex size-5 -translate-y-1/2 items-center justify-center opacity-0 outline-none",
              // Active for as long as its menu is open, wherever the pointer
              // went and however it was opened (click, keyboard, right-click).
              "[@media(hover:hover)]:hover:text-foreground data-[state=open]:text-foreground",
              // Just left of what follows the title: nothing, the sort
              // arrows, or the arrows and the sort position.
              !canSort
                ? "right-0"
                : sortIndex === -1
                  ? "right-4"
                  : "right-[26px]",
              "transition-[opacity,color] group-hover/column-header:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100",
              "focus-visible:ring-ring/50 focus-visible:ring-[3px]",
              "before:absolute before:-inset-y-2.5 before:right-0 before:-left-1 [@media(hover:none)]:before:-left-6",
              boxRadiusClassName,
            )}
          >
            <EllipsisVertical className="size-3.5" aria-hidden="true" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {sections.map((section, index) => (
            <Fragment key={section.key}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              {section}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
