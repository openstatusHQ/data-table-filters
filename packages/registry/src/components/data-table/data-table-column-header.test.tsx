// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  columnHeaderCellClassName,
  DataTableColumnHeader,
} from "@dtf/registry/components/data-table/data-table-column-header";
import { DataTableInfinite } from "@dtf/registry/components/data-table/data-table-infinite";
import { DataTableProvider } from "@dtf/registry/components/data-table/data-table-provider";
import { storeAllowsMultiSort } from "@dtf/registry/components/data-table/data-table-store-sync";
import { timingPhasesColumn } from "@dtf/registry/examples/infinite/timing-phases";
import { useMemoryAdapter } from "@dtf/registry/lib/store/adapters/memory";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import {
  dataTableFeatures,
  type DataTableFeatures,
} from "@dtf/registry/lib/table/features";
import {
  flexRender,
  useTable,
  type ColumnDef,
  type ReactTable,
  type SortingState,
} from "@tanstack/react-table";
import { act, useMemo, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * Multi-column sort: a plain click sorts by one column (as before), Shift+click
 * adds a column to the sort, and the header numbers the columns once there is
 * more than one. A store with `field.sort()` (URL, request) keeps carrying the
 * first sort only, a single `<columnKey>.<asc|desc>`; one with
 * `field.multiSort()` carries every sorted column. `DataTableInfinite` turns
 * multi-sort off on a `field.sort()` store, so the header never shows an
 * order the rows do not have.
 *
 * And the column menu behind the header: sort, pin, hide. Filters live in the
 * sidebar and the command, not here.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The menu is positioned by Radix's popper, which measures; jsdom cannot.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};
// `DataTableInfinite`'s toolbar asks whether it is on a small screen.
window.matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }) as unknown as MediaQueryList;

type Item = {
  id: string;
  level: string;
  latency: number;
  host: string;
  note: string;
  bytes: number;
  region: string;
};

const data: Item[] = [
  {
    id: "a",
    level: "warn",
    latency: 30,
    host: "one",
    note: "",
    bytes: 1,
    region: "eu",
  },
  {
    id: "b",
    level: "error",
    latency: 10,
    host: "two",
    note: "",
    bytes: 2,
    region: "us",
  },
  {
    id: "c",
    level: "warn",
    latency: 20,
    host: "one",
    note: "",
    bytes: 3,
    region: "eu",
  },
  {
    id: "d",
    level: "error",
    latency: 40,
    host: "two",
    note: "",
    bytes: 4,
    region: "eu",
  },
];

const columns: ColumnDef<DataTableFeatures, Item>[] = [
  { accessorKey: "id", header: "ID" },
  {
    accessorKey: "level",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Level" />
    ),
  },
  {
    accessorKey: "latency",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Latency" />
    ),
  },
  // Not sortable: a menu without the sort section.
  {
    accessorKey: "host",
    enableSorting: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Host" />
    ),
  },
  // Nothing applies: no sort, pin or hide.
  {
    accessorKey: "note",
    enableSorting: false,
    enablePinning: false,
    enableHiding: false,
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Note" />
    ),
  },
  // What the table renders for a column whose `header` is a string: sortable
  // by default, but its author offered no sort control.
  {
    accessorKey: "region",
    header: ({ column }) => (
      <DataTableColumnHeader column={column} title="Region" plainLabel />
    ),
  },
];

const schema = createSchema({ sort: field.sort() });

let container: HTMLDivElement;
let root: Root;
let sortingSeen: SortingState;
let tableSeen: ReactTable<DataTableFeatures, Item>;

function StoreSort() {
  const sort = useFilterState<Record<string, unknown>, unknown>((s) => s.sort);
  return <output data-store-sort>{JSON.stringify(sort ?? null)}</output>;
}

function Harness({
  definition = schema.definition,
  enableColumnPinning,
}: {
  definition?: SchemaDefinition;
  enableColumnPinning?: boolean;
}) {
  const adapter = useMemoryAdapter(definition, { id: "test" });
  const [sorting, setSorting] = useState<SortingState>([]);
  sortingSeen = sorting;
  // Memoized like `DataTableInfinite` does — see `table-options-identity.test.tsx`.
  const options = useMemo(
    () => ({
      features: dataTableFeatures,
      data,
      columns,
      state: { sorting },
      onSortingChange: setSorting,
      getRowId: (row: Item) => row.id,
      enableColumnPinning,
    }),
    [sorting, enableColumnPinning],
  );
  const table = useTable(options);
  tableSeen = table;

  return (
    <DataTableStoreProvider adapter={adapter}>
      <DataTableProvider
        table={table}
        columns={columns}
        filterFields={[]}
        sorting={sorting}
      >
        <StoreSort />
        <table>
          <thead>
            {table.getHeaderGroups().map((group) => (
              <tr key={group.id}>
                {group.headers.map((header) => (
                  <th
                    key={header.id}
                    data-column={header.column.id}
                    className={columnHeaderCellClassName}
                  >
                    {flexRender(
                      header.column.columnDef.header,
                      header.getContext(),
                    )}
                  </th>
                ))}
              </tr>
            ))}
          </thead>
          <tbody>
            {table.getRowModel().rows.map((row) => (
              <tr key={row.id} data-row={row.id} />
            ))}
          </tbody>
        </table>
      </DataTableProvider>
    </DataTableStoreProvider>
  );
}

function click(columnId: string, init: MouseEventInit = {}) {
  const button = container.querySelector(
    `th[data-column="${columnId}"] button`,
  );
  if (!button) throw new Error(`no sort button for ${columnId}`);
  act(() => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  });
}

function shiftClick(columnId: string) {
  click(columnId, { shiftKey: true });
}

function sortIndex(columnId: string) {
  return (
    container.querySelector(`th[data-column="${columnId}"] [data-sort-index]`)
      ?.textContent ?? null
  );
}

function trigger(columnId: string) {
  return container.querySelector<HTMLButtonElement>(
    `th[data-column="${columnId}"] button[aria-label^="Column options for"]`,
  );
}

function openMenu(columnId: string) {
  const button = trigger(columnId);
  if (!button) throw new Error(`no menu trigger for ${columnId}`);
  // Radix opens on pointerdown, not on click.
  act(() => {
    button.dispatchEvent(
      new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
    );
  });
}

// The menu is portaled to `document.body`.
function menuItems() {
  return [
    ...document.body.querySelectorAll<HTMLElement>(
      '[role="menu"] [role="menuitem"]',
    ),
  ];
}

function menuLabels() {
  return menuItems().map((item) => item.textContent);
}

function select(label: string) {
  const item = menuItems().find((el) => el.textContent?.startsWith(label));
  if (!item) throw new Error(`no menu item "${label}" in ${menuLabels()}`);
  act(() => {
    item.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function rowOrder() {
  return [...container.querySelectorAll("tr[data-row]")].map((row) =>
    row.getAttribute("data-row"),
  );
}

function storeSort() {
  return JSON.parse(
    container.querySelector("[data-store-sort]")?.textContent ?? "null",
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DataTableColumnHeader", () => {
  it("sorts by one column on a plain click, replacing any other sort", () => {
    click("level");
    expect(sortingSeen).toEqual([{ id: "level", desc: false }]);

    click("latency");
    expect(sortingSeen).toEqual([{ id: "latency", desc: true }]);
    expect(rowOrder()).toEqual(["d", "a", "c", "b"]);
  });

  it("keeps the single-sort cycle on plain clicks: first, flipped, off", () => {
    click("level");
    click("level");
    expect(sortingSeen).toEqual([{ id: "level", desc: true }]);
    click("level");
    expect(sortingSeen).toEqual([]);
  });

  it("adds a column to the sort on Shift+click and sorts rows by both", () => {
    click("level");
    shiftClick("latency");

    expect(sortingSeen).toEqual([
      { id: "level", desc: false },
      { id: "latency", desc: true },
    ]);
    // level asc, then latency desc within each level
    expect(rowOrder()).toEqual(["d", "b", "a", "c"]);
  });

  it("flips, then removes, only the Shift+clicked column", () => {
    click("level");
    shiftClick("latency");

    shiftClick("latency");
    expect(sortingSeen).toEqual([
      { id: "level", desc: false },
      { id: "latency", desc: false },
    ]);
    expect(rowOrder()).toEqual(["b", "d", "c", "a"]);

    shiftClick("latency");
    expect(sortingSeen).toEqual([{ id: "level", desc: false }]);
  });

  it("goes back to a single sort on a plain click", () => {
    click("level");
    shiftClick("latency");

    click("latency");
    expect(sortingSeen).toEqual([{ id: "latency", desc: false }]);
  });

  it("treats Shift+click as a plain click when nothing is sorted yet", () => {
    shiftClick("level");
    expect(sortingSeen).toEqual([{ id: "level", desc: false }]);
  });

  it("numbers the sorted columns only when more than one is sorted", () => {
    click("level");
    expect(sortIndex("level")).toBeNull();
    expect(sortIndex("latency")).toBeNull();

    shiftClick("latency");
    expect(sortIndex("level")).toBe("1");
    expect(sortIndex("latency")).toBe("2");

    shiftClick("latency");
    shiftClick("latency");
    expect(sortIndex("level")).toBeNull();
    expect(sortIndex("latency")).toBeNull();
  });

  it("keeps sending only the first sort to the store", () => {
    click("level");
    expect(storeSort()).toEqual({ id: "level", desc: false });

    // A second column changes neither the URL nor the request.
    shiftClick("latency");
    expect(storeSort()).toEqual({ id: "level", desc: false });

    // Flipping the first one does.
    shiftClick("level");
    expect(storeSort()).toEqual({ id: "level", desc: true });

    // Removing the first one promotes the next.
    shiftClick("level");
    expect(sortingSeen).toEqual([{ id: "latency", desc: true }]);
    expect(storeSort()).toEqual({ id: "latency", desc: true });
  });

  it("sends every sort, in order, to a store with a multi-sort field", () => {
    const multi = createSchema({ sort: field.multiSort() });
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Harness definition={multi.definition} />));
    expect(storeSort()).toEqual([]);

    click("level");
    expect(storeSort()).toEqual([{ id: "level", desc: false }]);

    // Numbers sort descending first.
    shiftClick("latency");
    expect(storeSort()).toEqual([
      { id: "level", desc: false },
      { id: "latency", desc: true },
    ]);

    // Flipping the second one reaches the store too.
    shiftClick("latency");
    expect(storeSort()).toEqual([
      { id: "level", desc: false },
      { id: "latency", desc: false },
    ]);

    // A plain click goes back to one sort, and the menu clears it.
    click("level");
    expect(storeSort()).toEqual(sortingSeen);
    expect(storeSort()).toHaveLength(1);
    openMenu("level");
    select("Clear sort");
    expect(sortingSeen).toEqual([]);
    expect(storeSort()).toEqual([]);
  });
});

describe("DataTableColumnHeader menu", () => {
  it("labels the trigger with the column title", () => {
    expect(trigger("level")?.getAttribute("aria-label")).toBe(
      "Column options for Level",
    );
  });

  // Regression: the trigger used to sit in the flow, next to the label, and
  // took 24px from every header: "Status" rendered as "S…" in a narrow column.
  it("lays the trigger over the end of the title, out of the flow", () => {
    const button = trigger("level")!;
    expect(button.classList.contains("absolute")).toBe(true);
    expect(button.classList.contains("shrink-0")).toBe(false);
    const wrapper = button.parentElement!;
    expect(wrapper.classList.contains("relative")).toBe(true);
    expect(wrapper.classList.contains("gap-1")).toBe(false);

    // Left of the sort arrows on a sortable column, at the edge otherwise.
    expect(button.classList.contains("right-4")).toBe(true);
    expect(trigger("host")!.classList.contains("right-0")).toBe(true);
    // And left of the sort position, once there is one.
    click("level");
    shiftClick("latency");
    expect(trigger("level")!.classList.contains("right-[26px]")).toBe(true);
  });

  it("fades the title under the trigger while the menu is open", () => {
    const mask =
      "[mask-image:linear-gradient(to_left,transparent_16px,black_28px)]";
    const title = () =>
      container.querySelector(`th[data-column="level"] span.truncate`)!;
    expect(title().classList.contains(mask)).toBe(false);
    // Hidden states are CSS only: on hover, on keyboard focus, on touch.
    expect(title().className).toContain(`group-hover/column-header:${mask}`);
    expect(title().className).toContain(`[@media(hover:none)]:${mask}`);
    openMenu("level");
    expect(title().classList.contains(mask)).toBe(true);
  });

  it("does not sort when the trigger is clicked", () => {
    const button = trigger("level");
    act(() => {
      button?.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
      button?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(sortingSeen).toEqual([]);
    expect(menuItems().length).toBeGreaterThan(0);
  });

  it("keeps sorting on a click on the label next to the trigger", () => {
    click("level");
    expect(sortingSeen).toEqual([{ id: "level", desc: false }]);
  });

  it("opens on right-click", () => {
    const th = container.querySelector('th[data-column="level"]');
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      th?.firstElementChild?.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(menuLabels()).toContain("Sort ascending");
  });

  // The trigger is the cue for which column the menu belongs to once the
  // pointer is on the menu, so it reads as active for as long as it is open.
  it("marks the trigger as open, however the menu was opened", () => {
    const button = trigger("level")!;
    expect(button.className).toContain("data-[state=open]:opacity-100");
    expect(button.className).toContain("data-[state=open]:text-foreground");
    expect(button.dataset.state).toBe("closed");

    openMenu("level");
    expect(button.dataset.state).toBe("open");
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(button.dataset.state).toBe("closed");

    act(() => {
      container
        .querySelector('th[data-column="level"]')
        ?.firstElementChild?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
        );
    });
    expect(button.dataset.state).toBe("open");
  });

  it("sorts ascending and descending, replacing any other sort", () => {
    click("latency");
    openMenu("level");
    select("Sort descending");
    expect(sortingSeen).toEqual([{ id: "level", desc: true }]);

    openMenu("level");
    select("Sort ascending");
    expect(sortingSeen).toEqual([{ id: "level", desc: false }]);
    expect(rowOrder()).toEqual(["b", "d", "a", "c"]);
  });

  it("offers Clear sort only on a sorted column and clears that one", () => {
    openMenu("level");
    expect(menuLabels()).not.toContain("Clear sort");
    select("Sort ascending");
    shiftClick("latency");

    openMenu("level");
    select("Clear sort");
    expect(sortingSeen).toEqual([{ id: "latency", desc: true }]);
  });

  it("pins to either edge and unpins", () => {
    openMenu("level");
    expect(menuLabels()).not.toContain("Unpin");
    select("Pin left");
    expect(tableSeen.state.columnPinning).toEqual({
      start: ["level"],
      end: [],
    });

    openMenu("level");
    // Already there, so only the other edge and Unpin are offered.
    expect(menuLabels()).not.toContain("Pin left");
    select("Pin right");
    expect(tableSeen.state.columnPinning).toEqual({
      start: [],
      end: ["level"],
    });

    openMenu("level");
    expect(menuLabels()).not.toContain("Pin right");
    select("Unpin");
    expect(tableSeen.state.columnPinning).toEqual({ start: [], end: [] });
  });

  it("hides the column", () => {
    openMenu("level");
    select("Hide column");
    expect(tableSeen.state.columnVisibility).toEqual({ level: false });
    expect(container.querySelector('th[data-column="level"]')).toBeNull();
  });

  it("leaves out the sections that do not apply", () => {
    // Sortable, pinnable, hideable.
    openMenu("level");
    expect(menuLabels()).toEqual([
      "Sort ascending",
      "Sort descending",
      "Pin left",
      "Pin right",
      "Hide column",
    ]);
    act(() => {
      document.body
        .querySelector('[role="menu"]')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
    });
    expect(menuItems()).toEqual([]);

    // Not sortable: no sort section.
    openMenu("host");
    expect(menuLabels()).toEqual(["Pin left", "Pin right", "Hide column"]);
  });

  // A table without pinning (`enableColumnPinning: false`, as on `/default`)
  // must not offer it: what is left is sorting and hiding.
  it("offers no pinning on a table that has it switched off", () => {
    act(() => root.render(<Harness enableColumnPinning={false} />));

    openMenu("level");
    expect(menuLabels()).toEqual([
      "Sort ascending",
      "Sort descending",
      "Hide column",
    ]);
    act(() => {
      document.body
        .querySelector('[role="menu"]')
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
    });

    openMenu("host");
    expect(menuLabels()).toEqual(["Hide column"]);
  });

  it("renders no trigger for a column with no applicable action", () => {
    expect(trigger("note")).toBeNull();
    expect(container.querySelector('th[data-column="note"]')?.textContent).toBe(
      "Note",
    );
  });

  // The menu is about the column. Filters have the sidebar and the command.
  it("offers no filter, whatever the column's filter is", () => {
    act(() => tableSeen.getColumn("level")?.setFilterValue(["warn"]));
    openMenu("level");
    expect(menuLabels()).toEqual([
      "Sort ascending",
      "Sort descending",
      "Pin left",
      "Pin right",
      "Hide column",
    ]);
    expect(document.body.querySelector('[role="menu"] input')).toBeNull();
    expect(
      document.body.querySelector('[role="menu"] [role="menuitemcheckbox"]'),
    ).toBeNull();
  });

  it("keeps a plain label plain and leaves sorting out of its menu", () => {
    const th = container.querySelector('th[data-column="region"]');
    // The only button is the trigger: the label does not sort.
    expect(th?.querySelectorAll("button").length).toBe(1);
    expect(th?.textContent).toBe("Region");

    openMenu("region");
    expect(menuLabels()).not.toContain("Sort ascending");
    expect(menuLabels()).not.toContain("Sort descending");
  });

  // Regression: the label was a ghost `Button`, whose hover background drew a
  // rounded box inside the cell (and, in dark mode, survived the
  // `hover:bg-transparent` meant to remove it).
  it("leaves the hover tint to the cell, and sorts from the whole cell", () => {
    const th = container.querySelector('th[data-column="level"]')!;
    const sort = th.querySelector("button")!;
    for (const token of sort.className.split(" ")) {
      expect(token, token).not.toMatch(/(^|:)bg-/);
    }
    // The hit area reaches over the cell's padding.
    expect(sort.className).toContain("before:-inset-x-2");
    expect(sort.className).toContain("before:-inset-y-1.5");

    // The cell tints itself, only around a header that does something.
    expect(th.querySelector("[data-column-header]")).not.toBeNull();
    expect(
      container.querySelector('th[data-column="note"] [data-column-header]'),
    ).toBeNull();
    expect(columnHeaderCellClassName).toContain(
      "[@media(hover:hover)]:has-[[data-column-header]]:hover:bg-muted",
    );
    expect(columnHeaderCellClassName).toContain(
      "has-[[data-column-menu][data-state=open]]:bg-muted",
    );
    expect(columnHeaderCellClassName).not.toContain("transition-all");
  });

  it("grows the trigger's hit area where there is no hover", () => {
    expect(trigger("level")!.className).toContain(
      "[@media(hover:none)]:before:-left-6",
    );
  });

  it("is what DataTableInfinite renders for a string header", () => {
    const source = readFileSync(
      join(__dirname, "data-table-infinite.tsx"),
      "utf8",
    );
    expect(source).toMatch(
      /typeof header\.column\s*\.columnDef\.header === "string"/,
    );
    expect(source).toMatch(/<DataTableColumnHeader[^>]*\bplainLabel\b/);
  });
});

describe("storeAllowsMultiSort", () => {
  it("follows the store's sort field", () => {
    expect(
      storeAllowsMultiSort(
        createSchema({ sort: field.multiSort() }).definition,
      ),
    ).toBe(true);
    expect(
      storeAllowsMultiSort(createSchema({ sort: field.sort() }).definition),
    ).toBe(false);
  });

  // Nothing is sent anywhere: the table sorts the rows it has.
  it("allows it without a sort field, or without a store", () => {
    expect(
      storeAllowsMultiSort(createSchema({ host: field.string() }).definition),
    ).toBe(true);
    expect(storeAllowsMultiSort(undefined)).toBe(true);
  });
});

/**
 * Regression: Shift+click always added a second sort and numbered the
 * headers, while a `field.sort()` store only ever sent the first one to the
 * server. The header showed an order the rows did not have.
 */
describe("DataTableInfinite multi-sort", () => {
  const fetchNextPage = () => Promise.resolve();
  let seen: ReactTable<DataTableFeatures, Item> | undefined;

  function Infinite({
    definition,
    enableMultiSort,
  }: {
    definition: SchemaDefinition;
    enableMultiSort?: boolean;
  }) {
    const adapter = useMemoryAdapter(definition, { id: "test" });
    return (
      <DataTableStoreProvider adapter={adapter}>
        <DataTableInfinite
          columns={columns}
          data={data}
          getRowId={(row) => row.id}
          fetchNextPage={fetchNextPage}
          tableId="multi-sort-test"
          enableMultiSort={enableMultiSort}
          footerSlot={<StoreSort />}
        />
      </DataTableStoreProvider>
    );
  }

  function mount(props: Parameters<typeof Infinite>[0]) {
    act(() => root.unmount());
    root = createRoot(container);
    act(() => root.render(<Infinite {...props} />));
  }

  const sortButton = (title: string) =>
    [...container.querySelectorAll<HTMLButtonElement>("thead th button")].find(
      (button) =>
        button.textContent === title && !button.hasAttribute("aria-label"),
    )!;
  const press = (title: string, shiftKey = false) =>
    act(() => {
      sortButton(title).dispatchEvent(
        new MouseEvent("click", { bubbles: true, shiftKey }),
      );
    });
  const sorted = () =>
    [...container.querySelectorAll("thead th")]
      .filter((th) => th.getAttribute("aria-sort") !== "none")
      .map((th) => th.textContent);

  it("ignores Shift on a single-sort store: one sort, no position badge", () => {
    mount({ definition: createSchema({ sort: field.sort() }).definition });
    press("Level");
    press("Latency", true);

    expect(sorted()).toEqual(["Latency"]);
    expect(container.querySelector("[data-sort-index]")).toBeNull();
    // What the header shows is what the server is asked for.
    expect(storeSort()).toEqual({ id: "latency", desc: true });
  });

  it("adds a sort on Shift+click on a multi-sort store", () => {
    mount({ definition: createSchema({ sort: field.multiSort() }).definition });
    press("Level");
    press("Latency", true);

    expect(sorted()).toEqual(["Level1", "Latency2"]);
    expect(storeSort()).toEqual([
      { id: "level", desc: false },
      { id: "latency", desc: true },
    ]);
  });

  it("keeps multi-sort where the store has no sort field", () => {
    mount({ definition: createSchema({ host: field.string() }).definition });
    press("Level");
    press("Latency", true);
    expect(sorted()).toEqual(["Level1", "Latency2"]);
  });

  it("lets the prop overrule the store", () => {
    mount({
      definition: createSchema({ sort: field.multiSort() }).definition,
      enableMultiSort: false,
    });
    press("Level");
    press("Latency", true);
    expect(sorted()).toEqual(["Latency"]);
  });
});

// Regression: the example's Timing Phases column rendered its own header
// element, which the table shows as it is: no menu, and no hover on the cell,
// next to columns that have both.
describe("timingPhasesColumn", () => {
  it("leaves its header to the table, as a title", () => {
    expect(timingPhasesColumn().header).toBe("Timing Phases");
  });
});
