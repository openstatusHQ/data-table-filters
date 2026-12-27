// @vitest-environment jsdom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useLocalStorage } from "@dtf/registry/hooks/use-local-storage";
import { getColumnPinningKey } from "@dtf/registry/lib/constants/local-storage";
import { useMemoryAdapter } from "@dtf/registry/lib/store/adapters/memory";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import {
  dataTableFeatures,
  type DataTableFeatures,
} from "@dtf/registry/lib/table/features";
import {
  flexRender,
  useTable,
  type ColumnDef,
  type ColumnPinningState,
  type ReactTable,
} from "@tanstack/react-table";
import { act, useMemo, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DataTableInfinite } from "./data-table-infinite";
import { LiveRow } from "./data-table-live/live-row";
import { DataTableContext, useDataTable } from "./data-table-provider";
import { DataTableViewOptions } from "./data-table-view-options";
import {
  columnPinningAttributes,
  columnPinningClassName,
  columnPinningStyle,
  columnPinningVars,
  observeColumnPinning,
} from "./utils";

/**
 * Column pinning, wired the way `DataTableInfinite` wires it: the state lives
 * in `useLocalStorage` under `getColumnPinningKey(tableId)`, the offsets are
 * CSS variables on an ancestor (`columnPinningVars`), and every header and cell
 * reads them through `columnPinningStyle`.
 *
 * jsdom has no layout, so "sticky" here means the classes, the offset the
 * cell reads and the variables it points at — which is everything the table
 * itself decides.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// cmdk measures its list and scrolls the active item into view; jsdom has
// neither API.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};
Element.prototype.scrollIntoView ??= () => {};

type Item = { id: string; name: string; level: string; host: string };

const data: Item[] = [{ id: "1", name: "one", level: "info", host: "a" }];

const columns: ColumnDef<DataTableFeatures, Item>[] = [
  { accessorKey: "id", size: 40 },
  { accessorKey: "name", size: 120 },
  { accessorKey: "level", size: 80 },
  { accessorKey: "host", size: 200 },
];

const NONE: ColumnPinningState = { start: [], end: [] };
const TABLE_ID = "pinning-test";

let container: HTMLDivElement;
let root: Root;
let table: ReactTable<DataTableFeatures, Item>;

function Harness({
  defaultColumnPinning = NONE,
  withViewOptions = false,
  enableColumnPinning,
}: {
  defaultColumnPinning?: ColumnPinningState;
  withViewOptions?: boolean;
  enableColumnPinning?: boolean;
}) {
  const [columnPinning, setColumnPinning] = useLocalStorage<ColumnPinningState>(
    getColumnPinningKey(TABLE_ID),
    defaultColumnPinning,
  );

  const options = useMemo(
    () => ({
      features: dataTableFeatures,
      manualPagination: true,
      data,
      columns,
      state: { columnPinning },
      onColumnPinningChange: setColumnPinning,
      enableColumnPinning,
    }),
    [columnPinning, setColumnPinning, enableColumnPinning],
  );
  const instance = useTable(options);
  table = instance;

  return (
    <div data-vars style={columnPinningVars(instance.getVisibleLeafColumns())}>
      {withViewOptions ? (
        <DataTableContext.Provider
          // `TData` is invariant in v9; the provider erases it the same way.
          value={
            {
              table: instance,
              columns,
              filterFields: [],
              columnFilters: [],
              sorting: [],
              rowSelection: {},
              columnOrder: [],
              columnVisibility: {},
              pagination: { pageIndex: 0, pageSize: 10 },
              enableColumnOrdering: true,
            } as ContextType<typeof DataTableContext>
          }
        >
          <DataTableViewOptions />
        </DataTableContext.Provider>
      ) : null}
      <table>
        <thead>
          {instance.getHeaderGroups().map((group) => (
            <tr key={group.id}>
              {group.headers.map((header) => (
                <th
                  key={header.id}
                  data-column={header.column.id}
                  style={columnPinningStyle(header.column)}
                  className={columnPinningClassName(header.column)}
                />
              ))}
            </tr>
          ))}
        </thead>
        <tbody>
          {instance.getRowModel().rows.map((row) => (
            <tr key={row.id}>
              {row.getVisibleCells().map((cell) => (
                <td
                  key={cell.id}
                  data-column={cell.column.id}
                  style={columnPinningStyle(cell.column)}
                  className={columnPinningClassName(cell.column)}
                >
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const mount = (props: Parameters<typeof Harness>[0] = {}) =>
  act(async () => root.render(<Harness {...props} />));

const vars = () => container.querySelector<HTMLElement>("[data-vars]")!.style;
const cells = (tag: "th" | "td") =>
  Array.from(container.querySelectorAll<HTMLElement>(tag));
const order = (tag: "th" | "td") => cells(tag).map((c) => c.dataset.column);
const cell = (tag: "th" | "td", id: string) =>
  cells(tag).find((c) => c.dataset.column === id)!;
const stored = () =>
  JSON.parse(localStorage.getItem(getColumnPinningKey(TABLE_ID))!);

beforeEach(() => {
  localStorage.clear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  localStorage.clear();
});

// `sticky` and the edge are classes (from `sm` up), the offset an inline
// variable both edges read.
const isSticky = (el: HTMLElement) => /(^| )sm:sticky( |$)/.test(el.className);
const edge = (el: HTMLElement) =>
  el.className.includes("sm:left-(--pin-offset)")
    ? "left"
    : el.className.includes("sm:right-(--pin-offset)")
      ? "right"
      : null;
const offset = (el: HTMLElement) => el.style.getPropertyValue("--pin-offset");

describe("column pinning", () => {
  it("renders no sticky cell until a column is pinned", async () => {
    await mount();

    expect(order("td")).toEqual(["id", "name", "level", "host"]);
    for (const el of [...cells("th"), ...cells("td")]) {
      expect(isSticky(el)).toBe(false);
      expect(el.className).toBe("");
    }
  });

  it("sticks pinned columns to their edge at cumulative offsets, in header and body", async () => {
    await mount();
    await act(async () => {
      table.getColumn("level")!.pin("start");
      table.getColumn("id")!.pin("start");
      table.getColumn("name")!.pin("end");
    });

    // Pinned groups render at the edges, in the order they were pinned.
    expect(order("th")).toEqual(["level", "id", "host", "name"]);
    expect(order("td")).toEqual(["level", "id", "host", "name"]);

    for (const tag of ["th", "td"] as const) {
      expect(isSticky(cell(tag, "level"))).toBe(true);
      expect(edge(cell(tag, "level"))).toBe("left");
      expect(offset(cell(tag, "level"))).toBe("var(--col-level-pin-offset)");
      expect(offset(cell(tag, "id"))).toBe("var(--col-id-pin-offset)");
      expect(edge(cell(tag, "name"))).toBe("right");
      expect(offset(cell(tag, "name"))).toBe("var(--col-name-pin-offset)");
      expect(isSticky(cell(tag, "host"))).toBe(false);
      // Nothing that would move the cell below `sm`, where it is not sticky.
      expect(cell(tag, "level").style.position).toBe("");
      expect(cell(tag, "level").style.left).toBe("");
      // Not locked to a width: the column keeps flexing with the table.
      expect(cell(tag, "id").style.width).toBe("");
      expect(cell(tag, "id").style.minWidth).toBe("");
      expect(cell(tag, "id").style.maxWidth).toBe("");
      expect(cell(tag, "level").className).toContain(
        "sm:[background-color:inherit]",
      );
    }

    expect(vars().getPropertyValue("--col-level-pin-offset")).toBe("0px");
    // `id` sits after `level` (80px wide).
    expect(vars().getPropertyValue("--col-id-pin-offset")).toBe("80px");
    expect(vars().getPropertyValue("--col-name-pin-offset")).toBe("0px");
    expect(vars().getPropertyValue("--col-host-pin-offset")).toBe("");
  });

  it("moves the offsets with a resize", async () => {
    await mount({ defaultColumnPinning: { start: ["level", "id"], end: [] } });
    expect(vars().getPropertyValue("--col-id-pin-offset")).toBe("80px");

    await act(async () => {
      table.setColumnSizing({ level: 135 });
    });

    expect(vars().getPropertyValue("--col-id-pin-offset")).toBe("135px");
  });

  it("keeps a pinned column in its group when the columns are reordered or hidden", async () => {
    await mount({ defaultColumnPinning: { start: ["level"], end: ["id"] } });

    await act(async () => {
      table.setColumnOrder(["host", "id", "name", "level"]);
    });
    expect(order("td")).toEqual(["level", "host", "name", "id"]);

    await act(async () => {
      table.setColumnPinning({ start: ["level", "name"], end: [] });
      table.getColumn("level")!.toggleVisibility(false);
    });
    // A hidden pinned column takes no room: the next one moves to the edge.
    expect(order("td")).toEqual(["name", "host", "id"]);
    expect(vars().getPropertyValue("--col-name-pin-offset")).toBe("0px");
  });

  it("unpins through the same column API", async () => {
    await mount({ defaultColumnPinning: { start: ["level"], end: [] } });
    expect(table.getColumn("level")!.getIsPinned()).toBe("start");

    await act(async () => {
      table.getColumn("level")!.pin(false);
    });

    expect(order("td")).toEqual(["id", "name", "level", "host"]);
    expect(isSticky(cell("td", "level"))).toBe(false);
    expect(vars().getPropertyValue("--col-level-pin-offset")).toBe("");
  });

  it("stores the pinning per table and restores it on the next mount", async () => {
    await mount({ defaultColumnPinning: { start: ["id"], end: [] } });
    // The developer's default is what renders before anything is stored.
    expect(isSticky(cell("td", "id"))).toBe(true);
    expect(localStorage.getItem(getColumnPinningKey(TABLE_ID))).toBeNull();

    await act(async () => {
      table.getColumn("host")!.pin("end");
    });
    expect(stored()).toEqual({ start: ["id"], end: ["host"] });

    act(() => root.unmount());
    root = createRoot(container);
    // A different default: the stored state wins over it.
    await mount({ defaultColumnPinning: NONE });

    expect(table.state.columnPinning).toEqual({ start: ["id"], end: ["host"] });
    expect(order("td")).toEqual(["id", "name", "level", "host"]);
    expect(edge(cell("td", "id"))).toBe("left");
    expect(offset(cell("td", "id"))).toBe("var(--col-id-pin-offset)");
    expect(edge(cell("td", "host"))).toBe("right");
    expect(offset(cell("td", "host"))).toBe("var(--col-host-pin-offset)");
  });
});

describe("DataTableViewOptions pin controls", () => {
  const button = (label: string, columnId: string) =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        `button[aria-label="${label}"]`,
      ),
    ).find((el) => el.closest(`[data-value="${columnId}"]`))!;

  async function open() {
    await mount({ withViewOptions: true });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
    });
  }

  it("pins and unpins a column without toggling its visibility", async () => {
    await open();

    await act(async () => {
      button("Pin level to the right", "level").click();
    });
    expect(table.state.columnPinning).toEqual({ start: [], end: ["level"] });
    // The row's own click handler hides the column; the button must not reach it.
    expect(table.getColumn("level")!.getIsVisible()).toBe(true);

    await act(async () => {
      button("Pin level to the left", "level").click();
    });
    expect(table.state.columnPinning).toEqual({ start: ["level"], end: [] });

    await act(async () => {
      button("Pin level to the left", "level").click();
    });
    expect(table.state.columnPinning).toEqual(NONE);
    expect(table.getColumn("level")!.getIsVisible()).toBe(true);
  });

  // A table without pinning (`enableColumnPinning: false`, as on `/default`)
  // lists its columns with no pin buttons.
  it("offers no pin buttons on a table that has pinning switched off", async () => {
    await mount({ withViewOptions: true, enableColumnPinning: false });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[role="combobox"]')!.click();
    });

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expect(dialog.querySelectorAll("[cmdk-item]")).toHaveLength(4);
    expect(dialog.querySelectorAll('button[aria-label^="Pin "]')).toHaveLength(
      0,
    );

    // Same harness with pinning on: a pair per column.
    act(() => root.unmount());
    root = createRoot(container);
    await open();
    expect(
      document.body.querySelectorAll('button[aria-label^="Pin "]'),
    ).toHaveLength(8);
  });

  // Regression: the label flipped to "Unpin from right" next to
  // `aria-pressed`, so the state was announced twice, and no label said which
  // column the button belongs to.
  it("names the column once and lets aria-pressed carry the state", async () => {
    await open();
    const right = () => button("Pin level to the right", "level");
    expect(right().getAttribute("aria-pressed")).toBe("false");
    expect(right().hasAttribute("title")).toBe(false);

    await act(async () => {
      right().click();
    });
    expect(right().getAttribute("aria-pressed")).toBe("true");
    expect(
      button("Pin level to the left", "level").getAttribute("aria-pressed"),
    ).toBe("false");
    // Every row has its own pair.
    expect(button("Pin host to the right", "host")).toBeDefined();
  });

  it("renders on a table state without pinning", () => {
    const column = table.getColumn("level")!;
    act(() => root.unmount());
    root = createRoot(container);
    expect(() =>
      act(() =>
        root.render(
          <DataTableContext.Provider
            value={
              {
                table: {
                  state: { columnOrder: [] },
                  getAllColumns: () => [column],
                },
                enableColumnOrdering: false,
              } as unknown as ContextType<typeof DataTableContext>
            }
          >
            <DataTableViewOptions />
          </DataTableContext.Provider>,
        ),
      ),
    ).not.toThrow();
    // The pin buttons only render in the open popover.
    expect(() =>
      act(() => {
        container
          .querySelector<HTMLButtonElement>('[role="combobox"]')!
          .click();
      }),
    ).not.toThrow();
    expect(
      button("Pin level to the left", "level").getAttribute("aria-pressed"),
    ).toBe("false");
  });
});

// Regression: the live row's cells took their column's width but not its
// pinning, so the indicator scrolled away from under a pinned level column.
describe("LiveRow with pinned columns", () => {
  async function mountLiveRow(pinning: ColumnPinningState) {
    await mount({ defaultColumnPinning: pinning });
    const instance = table;
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () =>
      root.render(
        <DataTableContext.Provider
          value={
            { table: instance } as unknown as ContextType<
              typeof DataTableContext
            >
          }
        >
          <table>
            <tbody>
              <LiveRow />
            </tbody>
          </table>
        </DataTableContext.Provider>,
      ),
    );
    return [...container.querySelectorAll<HTMLTableCellElement>("td")];
  }

  it("pins the cells that stand for a pinned column", async () => {
    // Rendered order: id, level (pinned), then name and host under the label.
    const [id, level, label] = await mountLiveRow({
      start: ["id", "level"],
      end: [],
    });
    for (const [cell, columnId] of [
      [id, "id"],
      [level, "level"],
    ] as const) {
      expect(isSticky(cell!)).toBe(true);
      expect(edge(cell!)).toBe("left");
      expect(offset(cell!)).toBe(`var(--col-${columnId}-pin-offset)`);
    }
    expect(isSticky(label!)).toBe(false);
    expect(label!.colSpan).toBe(2);
    // The label follows the pinned indicator instead of scrolling off: it
    // sticks where the indicator's cell ends, plus the cell's padding.
    const text = label!.querySelector("span")!;
    expect(text.textContent).toBe("Live Mode");
    expect(text.className).toContain("sm:sticky");
    expect(text.style.getPropertyValue("--pin-offset")).toBe(
      "var(--col-level-pin-offset)",
    );
    expect(text.style.getPropertyValue("--live-label-left")).toBe(
      "calc(var(--pin-offset) + var(--col-level-size) + 0.5rem)",
    );
  });

  it("leaves the row alone without pinned columns", async () => {
    const cells = await mountLiveRow(NONE);
    for (const cell of cells) expect(isSticky(cell)).toBe(false);
    expect(container.querySelector("td span.sm\\:sticky")).toBeNull();
  });
});

// Regression: local storage is user-editable and outlives the code that wrote
// it. A stored `{}` reached TanStack Table and threw in `getHeaderGroups`.
describe("DataTableInfinite with a malformed stored pinning", () => {
  const key = getColumnPinningKey("malformed-test");
  const schema = createSchema({ sort: field.sort() });
  const fetchNextPage = () => Promise.resolve();
  let instance: ReturnType<typeof useDataTable>["table"];

  function Probe() {
    instance = useDataTable().table;
    return null;
  }

  function InfiniteHarness({ inlineDefault = false }) {
    const adapter = useMemoryAdapter(schema.definition, { id: "test" });
    return (
      <DataTableStoreProvider adapter={adapter}>
        <DataTableInfinite
          columns={columns}
          data={data}
          fetchNextPage={fetchNextPage}
          tableId="malformed-test"
          defaultColumnPinning={
            inlineDefault ? { start: ["level"], end: [] } : LEVEL_START
          }
          footerSlot={<Probe />}
        />
      </DataTableStoreProvider>
    );
  }

  const LEVEL_START: ColumnPinningState = { start: ["level"], end: [] };
  const pinned = () =>
    Array.from(
      container.querySelectorAll<HTMLElement>("thead th[data-pinned]"),
    ).map((th) => [th.dataset.columnId, th.dataset.pinned]);

  beforeEach(() => {
    window.matchMedia ??= (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as unknown as MediaQueryList;
  });

  for (const value of ["{}", "null", '{"start":"level","end":[]}', "[1]"]) {
    it(`renders the default for ${value} and pins from there`, async () => {
      localStorage.setItem(key, value);
      const error = vi.spyOn(console, "error").mockImplementation(() => {});

      await act(async () => root.render(<InfiniteHarness />));
      expect(pinned()).toEqual([["level", "start"]]);

      // The updater gets the default too, not what was stored.
      await act(async () => instance.getColumn("host")!.pin("end"));
      expect(pinned()).toEqual([
        ["level", "start"],
        ["host", "end"],
      ]);
      expect(JSON.parse(localStorage.getItem(key)!)).toEqual({
        start: ["level"],
        end: ["host"],
      });
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });
  }

  // The docs pass the default inline. It must not become new state, new
  // options and a new table object on every render.
  for (const value of ["{}", null]) {
    it(`keeps one table across renders with an inline default (stored: ${value})`, async () => {
      if (value) localStorage.setItem(key, value);
      await act(async () => root.render(<InfiniteHarness inlineDefault />));
      const first = instance;
      await act(async () => root.render(<InfiniteHarness inlineDefault />));
      await act(async () => root.render(<InfiniteHarness inlineDefault />));
      expect(instance).toBe(first);
      expect(pinned()).toEqual([["level", "start"]]);
    });
  }

  it("keeps a valid stored pinning", async () => {
    localStorage.setItem(key, JSON.stringify({ start: [], end: ["name"] }));
    await act(async () => root.render(<InfiniteHarness />));
    expect(pinned()).toEqual([["name", "end"]]);
  });
});

describe("observeColumnPinning", () => {
  /** A table whose header cells report the given widths. */
  function tableOf(
    columns: [id: string, pinned: false | "start" | "end", width: number][],
  ) {
    const table = document.createElement("table");
    const row = table.createTHead().insertRow();
    const widths = new Map<Element, number>();
    for (const [id, pinned, width] of columns) {
      const th = document.createElement("th");
      const attributes = columnPinningAttributes({
        id,
        getIsPinned: () => pinned,
      });
      th.dataset.columnId = attributes["data-column-id"];
      if (attributes["data-pinned"]) {
        th.dataset.pinned = attributes["data-pinned"];
      }
      th.getBoundingClientRect = () => ({ width: widths.get(th) }) as DOMRect;
      widths.set(th, width);
      row.append(th);
    }
    return {
      table,
      resize: (id: string, width: number) =>
        widths.set(table.querySelector(`[data-column-id="${id}"]`)!, width),
      offset: (id: string) =>
        table.style.getPropertyValue(
          `--col-${id.replaceAll(".", "-")}-pin-offset`,
        ),
    };
  }

  let resized: () => void;
  let observed: Element[];
  let disconnected: boolean;
  beforeEach(() => {
    observed = [];
    disconnected = false;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          resized = callback;
        }
        observe(element: Element) {
          observed.push(element);
        }
        disconnect() {
          disconnected = true;
        }
      },
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  // Regression: the offsets were sums of `getSize()`. A column stretched to
  // fill the table (or one with no size at all) is wider than that, so the
  // next pinned column sat under it.
  it("starts each pinned column where the measured ones before it end", () => {
    const { table, offset } = tableOf([
      ["date", "start", 750],
      ["latency", "start", 110],
      ["host", false, 125],
      ["timing.dns", "end", 90],
      ["timing", "end", 130],
    ]);
    observeColumnPinning(table);
    expect(offset("date")).toBe("0px");
    expect(offset("latency")).toBe("750px");
    // The end group counts from the right edge.
    expect(offset("timing")).toBe("0px");
    expect(offset("timing.dns")).toBe("130px");
    expect(offset("host")).toBe("");
  });

  it("follows a pinned header and the table as they change size", () => {
    const { table, offset, resize } = tableOf([
      ["date", "start", 750],
      ["latency", "start", 110],
      ["host", false, 125],
    ]);
    observeColumnPinning(table);
    expect(observed).toContain(table);
    expect(observed).toContain(table.querySelector('[data-column-id="date"]'));
    expect(observed).not.toContain(
      table.querySelector('[data-column-id="host"]'),
    );

    resize("date", 1163);
    resized();
    expect(offset("latency")).toBe("1163px");
  });

  it("takes its variables back on cleanup", () => {
    const { table, offset } = tableOf([
      ["date", "start", 750],
      ["latency", "start", 110],
    ]);
    const stop = observeColumnPinning(table);
    stop();
    expect(disconnected).toBe(true);
    // The ones `columnPinningVars` set further up apply again.
    expect(offset("latency")).toBe("");
  });

  it("measures once where there is no ResizeObserver", () => {
    vi.unstubAllGlobals();
    vi.stubGlobal("ResizeObserver", undefined);
    const { table, offset } = tableOf([
      ["date", "start", 200],
      ["latency", "start", 110],
    ]);
    expect(() => observeColumnPinning(table)).not.toThrow();
    expect(offset("latency")).toBe("200px");
  });
});

describe("pinning in the table blocks", () => {
  const source = (file: string) => readFileSync(join(__dirname, file), "utf8");

  it("re-renders the memoized rows when the pinning changes", () => {
    // The cells sit behind a `Subscribe` whose selector is the only thing that
    // re-runs them — a slice missing from it leaves the old cells on screen.
    const infinite = source("data-table-infinite.tsx");
    const selectorAt = infinite.indexOf("selector={(state) => ({");
    expect(selectorAt).toBeGreaterThan(-1);
    const selector = infinite.slice(
      selectorAt,
      infinite.indexOf("})}", selectorAt),
    );
    expect(selector).toMatch(/columnPinning: state\.columnPinning/);
  });

  it("stores the infinite table's pinning under its own key and keeps it out of the URL", () => {
    const infinite = source("data-table-infinite.tsx");
    expect(infinite).toMatch(/getColumnPinningKey\(tableId\)/);
    expect(infinite).toMatch(/onColumnPinningChange: setColumnPinning/);
    expect(getColumnPinningKey("logs")).toBe("data-table-column-pinning-logs");
  });

  // Regression: pinning the one flexible column left a gap right of the
  // table. The offsets are measured, so no pinned column needs a locked width.
  it("measures the offsets of the infinite table's pinned columns", () => {
    const infinite = source("data-table-infinite.tsx");
    expect(infinite).toMatch(/observeColumnPinning\(tableRef\.current\)/);
    expect(infinite).toMatch(
      /\{\.\.\.columnPinningAttributes\(header\.column\)\}/,
    );
  });

  // Regression: pinned cells stack above the row, so they cut its selected /
  // detail / focus outline at every pinned column.
  it("draws the row's ring over its pinned cells", () => {
    const infinite = source("data-table-infinite.tsx");
    const ring = infinite.slice(
      infinite.indexOf("after:pointer-events-none after:absolute"),
    );
    // Level with the pinned cells (`sm:z-10`) and after them in the row.
    expect(ring).toMatch(/after:inset-0 after:z-10 after:border\b/);
    for (const state of [
      "focus-visible",
      "data-detail",
      "data-[state=selected]",
    ]) {
      expect(ring).toContain(`${state}:after:border-primary`);
      // The same states the outline itself shows in.
      expect(infinite).toContain(`${state}:outline-solid`);
    }
  });

  it("lays the live row out in the order the rows render in", () => {
    const liveRow = source("data-table-live/live-row.tsx");
    expect(liveRow).toMatch(/getStartVisibleLeafColumns\(\)/);
    expect(liveRow).toMatch(/getEndVisibleLeafColumns\(\)/);
  });
});
