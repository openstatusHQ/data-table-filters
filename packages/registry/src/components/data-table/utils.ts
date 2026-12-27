// TODO: check if we can move to /data-table-filter-command/utils.ts
import {
  ARRAY_DELIMITER,
  RANGE_DELIMITER,
  SLIDER_DELIMITER,
  type FilterOperator,
} from "@dtf/registry/lib/delimiters";
import type { ColumnFiltersState } from "@tanstack/react-table";
import type { CSSProperties } from "react";
import { z } from "zod";
import type { DataTableFilterField } from "./types";

export function deserialize<T extends z.ZodObject>(schema: T) {
  const castToSchema = z.preprocess((val) => {
    if (typeof val !== "string") return val;
    return val
      .trim()
      .split(" ")
      .reduce(
        (prev, curr) => {
          // Split on the FIRST colon only — values legitimately contain colons
          // (urls, timestamps), and `split(":")` would truncate them.
          const separatorIndex = curr.indexOf(":");
          // -1 = no separator, 0 = empty name; both are skipped
          if (separatorIndex < 1) return prev;
          const name = curr.slice(0, separatorIndex);
          const value = curr.slice(separatorIndex + 1);
          if (!value) return prev;
          prev[name] = value;
          return prev;
        },
        {} as Record<string, unknown>,
      );
  }, schema);
  return (value: string) => castToSchema.safeParse(value);
}

export function serializeColumnFilters<TData>(
  columnFilters: ColumnFiltersState,
  filterFields?: DataTableFilterField<TData>[],
) {
  return columnFilters.reduce((prev, curr) => {
    const { type, commandDisabled } = filterFields?.find(
      (field) => curr.id === field.value,
    ) || { commandDisabled: true }; // if column filter is not found, disable the command by default

    if (commandDisabled) return prev;

    if (Array.isArray(curr.value)) {
      if (type === "slider") {
        return `${prev}${curr.id}:${curr.value.join(SLIDER_DELIMITER)} `;
      }
      if (type === "checkbox") {
        return `${prev}${curr.id}:${curr.value.join(ARRAY_DELIMITER)} `;
      }
      if (type === "timerange") {
        return `${prev}${curr.id}:${curr.value.join(RANGE_DELIMITER)} `;
      }
    }

    return `${prev}${curr.id}:${curr.value} `;
  }, "");
}

const OPERATOR_LABELS: Record<FilterOperator, string> = {
  not: "is not",
  is: "is exactly",
  isNot: "is not exactly",
  gt: "is greater than",
  gte: "is at least",
  lt: "is less than",
  lte: "is at most",
};

/**
 * An operator in words, as the filter controls caption a value that carries
 * one (`level:!error` → "is not"). One wording for every control, shown in one
 * place: a muted line right above the control (`operatorCaptionClassName`).
 */
export function operatorLabel(operator: FilterOperator): string {
  return OPERATOR_LABELS[operator];
}

export const operatorCaptionClassName = "text-muted-foreground px-2 text-xs";

/**
 * Whether another `fetchNextPage()` would actually return rows.
 *
 * `hasNextPage` alone is not enough for cursor pagination as this table's API
 * implements it: the response reports `nextCursor: null` only once a page comes
 * back *empty*, so after the final row React Query still believes there is a
 * next page. Left to `hasNextPage`, the button keeps offering "Load More" until
 * one wasted click fetches nothing and flips it to "No more data to load".
 *
 * When the server reports how many rows match the active filters, that count is
 * authoritative and lets us stop one page early. Consumers that do not pass
 * `filterRows` keep the plain `hasNextPage` behaviour.
 */
export function canLoadMore({
  hasNextPage,
  filterRows,
  totalRowsFetched,
}: {
  hasNextPage?: boolean;
  filterRows?: number;
  totalRowsFetched?: number;
}): boolean {
  if (!hasNextPage) return false;
  if (filterRows === undefined || totalRowsFetched === undefined) return true;
  return totalRowsFetched < filterRows;
}

/**
 * The sizing bounds TanStack merges into every column def
 * (`getDefaultColumnSizingColumnDef` in table-core, not re-exported).
 */
const TANSTACK_SIZE_DEFAULTS = {
  minSize: 20,
  maxSize: Number.MAX_SAFE_INTEGER,
};

/**
 * Derive a header/cell width style from the column's sizing mode:
 *
 * - resizable → track the measured size var (`clamp` is `"min"` on headers so
 *   a drag can grow past the content, `"max"` on cells so `truncate` kicks in)
 * - locked (`maxSize` on the def) → pin the var as width, min and max
 * - floor only (`minSize` without `maxSize`) → flex, but never below the floor
 * - unsized → flex freely
 *
 * TanStack merges its own defaults (`minSize: 20`, `maxSize: MAX_SAFE_INTEGER`)
 * into every `columnDef`, so "not set" has to be read as "still the default".
 * Reading presence alone locked every column, and a table narrower than its
 * container then spread the surplus over all of them instead of letting the
 * one unsized column absorb it.
 */
export function columnSizeStyle(
  column: {
    getCanResize: () => boolean;
    columnDef: { minSize?: number; maxSize?: number };
  },
  sizeVar: string,
  clamp: "min" | "max",
): CSSProperties | undefined {
  const width = `var(${sizeVar})`;
  if (column.getCanResize()) {
    return clamp === "min"
      ? { width, minWidth: width }
      : { width, maxWidth: width };
  }
  const { minSize, maxSize } = column.columnDef;
  const hasMax =
    maxSize !== undefined && maxSize !== TANSTACK_SIZE_DEFAULTS.maxSize;
  const hasMin =
    minSize !== undefined && minSize !== TANSTACK_SIZE_DEFAULTS.minSize;
  if (hasMax) return { width, minWidth: width, maxWidth: width };
  if (hasMin) return { minWidth: width };
  return undefined;
}

/** The slice of a TanStack column the pinning helpers read. */
type PinnableColumn = {
  id: string;
  getIsPinned: () => false | "start" | "end";
};

/** `timing.dns` → `--col-timing-dns-pin-offset`: dots are not valid in a CSS variable name. */
const pinOffsetVar = (id: string) =>
  `--col-${id.replaceAll(".", "-")}-pin-offset`;

/**
 * CSS variables for every pinned column: how far it sits from its edge. Set
 * them on an ancestor of the table and hand each header and cell
 * `columnPinningStyle`.
 *
 * Variables rather than inline pixels for the reason `columnSizeVars` exists:
 * one element carries them, so the offsets of every pinned cell follow without
 * re-rendering a single row.
 *
 * These are sums of `getSize()`, which is only where a column ends when every
 * column renders at its size. A table that stretches a column to fill its
 * container does not, so in the browser `observeColumnPinning` replaces them
 * with the measured ones. They remain the first render's values.
 *
 * Pass the visible leaf columns. `getStart("start")` / `getAfter("end")` are
 * TanStack's cumulative offsets within the pinned group.
 */
export function columnPinningVars(
  columns: (PinnableColumn & {
    getStart: (position: "start") => number;
    getAfter: (position: "end") => number;
  })[],
): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const column of columns) {
    const pinned = column.getIsPinned();
    if (!pinned) continue;
    const offset =
      pinned === "start" ? column.getStart("start") : column.getAfter("end");
    vars[pinOffsetVar(column.id)] = `${offset}px`;
  }
  return vars;
}

/**
 * The offset of a pinned header or cell, read from the variable
 * `columnPinningVars` sets; `undefined` for a column that is not pinned.
 * Spread it after `columnSizeStyle`, next to `columnPinningClassName`.
 *
 * Only the value lives here. `position: sticky` and the edge the offset
 * applies to are classes, so they can sit behind a breakpoint: on a phone two
 * or three pinned columns would cover the whole scroll area.
 *
 * A pinned column keeps the width it had. Locking it to `getSize()` took the
 * one flexible column out of the layout, and the table stopped short of its
 * container.
 */
export function columnPinningStyle(
  column: PinnableColumn,
): CSSProperties | undefined {
  if (!column.getIsPinned()) return undefined;
  return { "--pin-offset": `var(${pinOffsetVar(column.id)})` } as CSSProperties;
}

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

/**
 * The column pinning read from local storage, or `fallback` when it is not
 * `{ start: string[], end: string[] }`. Local storage is user-editable and
 * outlives the code that wrote it, and TanStack Table reads both arrays
 * without checking them: a stored `{}` throws while it builds the header
 * groups. A valid value is returned as is, so its identity stays stable.
 */
export function parseColumnPinning<
  T extends { start: string[]; end: string[] },
>(value: unknown, fallback: T): T {
  if (typeof value !== "object" || value === null) return fallback;
  const { start, end } = value as Record<string, unknown>;
  return isStringArray(start) && isStringArray(end) ? (value as T) : fallback;
}

/**
 * The attributes `observeColumnPinning` finds a pinned header by. Spread them
 * on every header cell.
 */
export function columnPinningAttributes(column: PinnableColumn) {
  return {
    "data-column-id": column.id,
    "data-pinned": column.getIsPinned() || undefined,
  };
}

/**
 * Keeps the offsets of the pinned columns in step with the widths the browser
 * gave them: each pinned header starts where the ones between it and its edge
 * end. Writes the variables of `columnPinningVars` on `table`, where they
 * override the ones set further up, and again whenever a pinned header or the
 * table changes size (a resize drag, the sidebar, the window).
 *
 * Call it in a layout effect that re-runs when the pinned, visible or ordered
 * columns change, and return the cleanup:
 *
 * ```ts
 * useLayoutEffect(() => {
 *   if (tableRef.current) return observeColumnPinning(tableRef.current);
 * }, [columnPinning, columnVisibility, columnOrder]);
 * ```
 *
 * `table` is the `<table>` or any element around it that is inside the one
 * carrying `columnPinningVars`. The headers need `columnPinningAttributes`.
 */
export function observeColumnPinning(table: HTMLElement): () => void {
  const headers = (side: "start" | "end") => [
    ...table.querySelectorAll<HTMLElement>(
      `thead th[data-pinned="${side}"][data-column-id]`,
    ),
  ];
  const written = new Set<string>();
  const measure = () => {
    // Each group from its edge inwards, summing as it goes.
    for (const group of [headers("start"), headers("end").reverse()]) {
      let offset = 0;
      for (const header of group) {
        const name = pinOffsetVar(header.dataset.columnId!);
        table.style.setProperty(name, `${offset}px`);
        written.add(name);
        offset += header.getBoundingClientRect().width;
      }
    }
  };
  measure();
  const observer =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
  observer?.observe(table);
  for (const header of [...headers("start"), ...headers("end")]) {
    observer?.observe(header);
  }
  return () => {
    observer?.disconnect();
    for (const name of written) table.style.removeProperty(name);
  };
}

/**
 * A pinned cell is opaque, so the cells scrolling under it do not show
 * through, and still takes its row's tint (hover, selected, the header's).
 *
 * `[background-color:inherit]` rather than `bg-inherit`: `cn` reads that and
 * the gradient as one group and drops the first, which left pinned cells
 * without the row's colour.
 */
const PINNED =
  "sm:sticky sm:z-10 sm:[background-color:inherit] sm:bg-linear-to-r sm:from-background sm:to-background sm:before:pointer-events-none sm:before:absolute sm:before:inset-0 sm:before:-z-1 sm:before:bg-inherit";

/**
 * The classes of a pinned header or cell, next to `columnPinningStyle`;
 * `undefined` for a column that is not pinned. Pinning starts at `sm`: below
 * it the column scrolls with the others.
 *
 * The edge of the pinned group is always drawn. A start-pinned cell already
 * ends in the row's column separator; an end-pinned cell draws the same line
 * on its left as a shadow, which sits on top of its neighbour's separator
 * instead of doubling it.
 */
export function columnPinningClassName(
  column: PinnableColumn,
): string | undefined {
  const pinned = column.getIsPinned();
  if (!pinned) return undefined;
  return pinned === "start"
    ? `${PINNED} sm:left-(--pin-offset)`
    : `${PINNED} sm:right-(--pin-offset) sm:shadow-[-1px_0_0_var(--border)]`;
}

/**
 * Estimated height of one data row before it has been measured: `text-sm`
 * (20px line height) plus the cell's `p-2` vertical padding (16px) plus the
 * row's bottom border (1px).
 */
export const DEFAULT_VIRTUAL_ROW_HEIGHT = 37;

/**
 * The estimate handed to the row virtualizer. A non-positive or non-finite
 * `virtualRowHeight` would collapse the spacer rows and make every row
 * unreachable by scrolling, so it falls back to the default instead.
 */
export function getVirtualRowEstimate(virtualRowHeight?: number): number {
  return virtualRowHeight !== undefined &&
    Number.isFinite(virtualRowHeight) &&
    virtualRowHeight > 0
    ? virtualRowHeight
    : DEFAULT_VIRTUAL_ROW_HEIGHT;
}

/**
 * Heights for the spacer rows that stand in for the unmounted rows above and
 * below the virtualized window, so the scroll container keeps the height (and
 * the scrollbar) of the full row set.
 *
 * `scrollMargin` is the sticky header: the virtualizer offsets every item by
 * it, but the header already occupies that space in the table flow, so the top
 * spacer must not count it twice. `totalSize` is the virtualizer's
 * `getTotalSize()`, which leaves the margin out while every item's `end`
 * includes it, so the bottom spacer adds the margin back before subtracting.
 */
export function getVirtualSpacerHeights({
  virtualItems,
  totalSize,
  scrollMargin = 0,
}: {
  virtualItems: readonly { start: number; end: number }[];
  totalSize: number;
  scrollMargin?: number;
}): { top: number; bottom: number } {
  const first = virtualItems[0];
  const last = virtualItems[virtualItems.length - 1];
  if (!first || !last) return { top: 0, bottom: 0 };
  return {
    top: Math.max(0, first.start - scrollMargin),
    bottom: Math.max(0, totalSize + scrollMargin - last.end),
  };
}

/** The parts of a DOM element `measureVirtualRow` reads. */
type MeasurableRow = {
  getBoundingClientRect(): { height: number };
  hasAttribute(name: string): boolean;
  previousElementSibling: MeasurableRow | null;
};

/**
 * Height the virtualizer records for a mounted data row.
 *
 * A `renderLiveRow` marker is an extra `<tr>` in front of its row that the
 * virtualizer knows nothing about. Its height is folded into the row it
 * belongs to, so the spacers stay right while the marker is mounted and the
 * scroll height does not change when its row leaves the window. Every sibling
 * between the row and the previous data row (`data-index`) or the top spacer
 * (`data-virtual-spacer`) counts as part of the row.
 */
export function measureVirtualRow(element: MeasurableRow): number {
  let height = element.getBoundingClientRect().height;
  let previous = element.previousElementSibling;
  while (
    previous &&
    !previous.hasAttribute("data-index") &&
    !previous.hasAttribute("data-virtual-spacer")
  ) {
    height += previous.getBoundingClientRect().height;
    previous = previous.previousElementSibling;
  }
  return height;
}
