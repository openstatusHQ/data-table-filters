// @vitest-environment jsdom

import { DataTableContext } from "@dtf/registry/components/data-table/data-table-provider";
import { useDataTableStoreSync } from "@dtf/registry/components/data-table/data-table-store-sync";
import { useMemoryAdapter } from "@dtf/registry/lib/store/adapters/memory";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { act, useState, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The store ↔ table sync, with the table's state and the store both real.
 *
 * The table used to only write to the store. With the nuqs adapter the
 * browser's back button changes the store, and nothing told the table: the URL
 * and the rows went back, the sidebar and the command stayed.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Filter = { id: string; value: unknown };
type Sort = { id: string; desc: boolean };
type State = Record<string, unknown>;

const schema = createSchema({
  level: field.array(field.string()),
  host: field.string(),
  sort: field.sort(),
  uuid: field.string(),
});

let container: HTMLDivElement;
let root: Root;
let adapter: ReturnType<typeof useMemoryAdapter<State>>;
let setState: ReturnType<typeof vi.spyOn>;
let table: {
  columnFilters: Filter[];
  sorting: Sort[];
  rowSelection: Record<string, boolean>;
  setColumnFilters: (filters: Filter[]) => void;
  setSorting: (sorting: Sort[]) => void;
  setRowSelection: (selection: Record<string, boolean>) => void;
};

function Sync({
  filterFields,
  defaultSorting,
}: {
  filterFields: { value: string }[];
  defaultSorting: Sort[];
}) {
  const [columnFilters, setColumnFilters] = useState<Filter[]>([]);
  const [sorting, setSorting] = useState<Sort[]>(defaultSorting);
  const [rowSelection, setRowSelection] = useState<Record<string, boolean>>({});
  table = {
    columnFilters,
    sorting,
    rowSelection,
    setColumnFilters,
    setSorting,
    setRowSelection,
  };
  const context = {
    table: {
      state: { columnFilters },
      options: { enableMultiRowSelection: false },
      getColumn: () => undefined,
      setColumnFilters,
      setSorting,
      setRowSelection,
    },
    filterFields,
    sorting,
    rowSelection,
  } as unknown as ContextType<typeof DataTableContext>;
  return (
    <DataTableContext.Provider value={context}>
      <Run />
    </DataTableContext.Provider>
  );
}

function Run() {
  useDataTableStoreSync();
  return null;
}

function App(props: Parameters<typeof Sync>[0]) {
  adapter = useMemoryAdapter<State>(schema.definition, { id: "test" });
  return (
    <DataTableStoreProvider adapter={adapter}>
      <Sync {...props} />
    </DataTableStoreProvider>
  );
}

const fields = () => [{ value: "level" }, { value: "host" }];

function render(filterFields = fields(), defaultSorting: Sort[] = []) {
  act(() =>
    root.render(
      <App filterFields={filterFields} defaultSorting={defaultSorting} />,
    ),
  );
  setState ??= vi.spyOn(adapter, "setState");
}

/**
 * A change the table did not make: what "back" does through nuqs.
 *
 * `act` returns after the synchronization ran, so a write the table sent back
 * is already among the calls: the change itself has to be the only one.
 */
function store(partial: State) {
  setState.mockClear();
  act(() => adapter.setState(partial));
  expect(setState.mock.calls).toEqual([[partial]]);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setState = undefined as unknown as typeof setState;
});

describe("useDataTableStoreSync, store → table", () => {
  it("takes over filters the store changed, and does not send them back", () => {
    render();
    store({ level: ["error"], host: { operator: "not", value: "api" } });
    expect(table.columnFilters).toEqual([
      { id: "level", value: ["error"] },
      { id: "host", value: { operator: "not", value: "api" } },
    ]);
  });

  it("drops a filter the store no longer has", () => {
    render();
    store({ level: ["error", "warn"], host: "api" });
    store({ level: ["error"], host: null });
    expect(table.columnFilters).toEqual([{ id: "level", value: ["error"] }]);
    store({ level: [] });
    expect(table.columnFilters).toEqual([]);
  });

  it("still sends what the table changes, once", () => {
    render();
    act(() => table.setColumnFilters([{ id: "level", value: ["error"] }]));
    expect(setState).toHaveBeenCalledTimes(1);
    expect(setState).toHaveBeenLastCalledWith({ level: ["error"] });
    // The store's own notification of that write changes nothing.
    expect(table.columnFilters).toEqual([{ id: "level", value: ["error"] }]);

    store({ level: ["warn"] });
    act(() => table.setColumnFilters([]));
    expect(setState).toHaveBeenLastCalledWith({ level: null });
  });

  // Regression: the filter fields are new with every set of facets, which
  // re-ran the write with the filters the store had just replaced: "back"
  // pushed the page it left onto the history again.
  it("does not write stale filters back when only the fields change", () => {
    render();
    act(() => table.setColumnFilters([{ id: "level", value: ["error"] }]));
    setState.mockClear();
    act(() => {
      adapter.setState({ level: ["warn"] });
      root.render(<App filterFields={fields()} defaultSorting={[]} />);
    });
    // the change itself, and nothing sent back
    expect(setState.mock.calls).toEqual([[{ level: ["warn"] }]]);
    setState.mockClear();
    render(fields());
    expect(table.columnFilters).toEqual([{ id: "level", value: ["warn"] }]);
    expect(setState).not.toHaveBeenCalled();
  });

  it("leaves filters on columns the store does not hold", () => {
    render([{ value: "level" }]);
    act(() => table.setColumnFilters([{ id: "local", value: "kept" }]));
    store({ level: ["error"] });
    expect(table.columnFilters).toEqual([
      { id: "local", value: "kept" },
      { id: "level", value: ["error"] },
    ]);
  });

  it("takes over the sort and the opened row", () => {
    render();
    store({ sort: { id: "latency", desc: true }, uuid: "row-1" });
    expect(table.sorting).toEqual([{ id: "latency", desc: true }]);
    expect(table.rowSelection).toEqual({ "row-1": true });
    store({ sort: null, uuid: null });
    expect(table.sorting).toEqual([]);
    expect(table.rowSelection).toEqual({});
  });

  it("keeps a default sort the store never held", () => {
    render(fields(), [{ id: "date", desc: true }]);
    store({ level: ["error"] });
    expect(table.sorting).toEqual([{ id: "date", desc: true }]);
  });
});
