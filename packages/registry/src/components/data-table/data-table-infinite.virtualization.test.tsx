// @vitest-environment jsdom

import { DataTableInfinite } from "@dtf/registry/components/data-table/data-table-infinite";
import { useMemoryAdapter } from "@dtf/registry/lib/store/adapters/memory";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import type { DataTableFeatures } from "@dtf/registry/lib/table/features";
import type { ColumnDef } from "@tanstack/react-table";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opt-in row virtualization (`virtualizeRows`).
 *
 * The docs have long claimed rows are virtualized and `@tanstack/react-virtual`
 * has long been a registry dependency, but `DataTableInfinite` mounted every
 * loaded row, so a table that had scrolled through thousands of rows kept
 * thousands of row elements (and their cell subtrees) alive.
 *
 * These tests pin the contract: off by default with every row mounted, and
 * when on, only a window of rows is mounted between spacer rows that preserve
 * the scroll height, while the "Load More" footer, row selection and Enter
 * key activation keep working.
 */

// React's act() warning is noise here: this is a jsdom test, not a renderer.
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Item = { id: string; label: string };

const ROW_COUNT = 200;
const data: Item[] = Array.from({ length: ROW_COUNT }, (_, index) => ({
  id: `row-${index}`,
  label: `Row ${index}`,
}));

const columns: ColumnDef<DataTableFeatures, Item>[] = [
  { accessorKey: "id", header: "Id" },
  { accessorKey: "label", header: "Label" },
];

const schema = createSchema({
  uuid: field.string(),
  live: field.boolean().default(false),
});

let container: HTMLDivElement;
let root: Root;
let originalRect: typeof HTMLElement.prototype.getBoundingClientRect;
let originalResizeObserver: typeof globalThis.ResizeObserver;
let originalMatchMedia: typeof window.matchMedia;

function Harness({ virtualizeRows }: { virtualizeRows?: boolean }) {
  const adapter = useMemoryAdapter(schema.definition, { id: "virtual-test" });
  return (
    <DataTableStoreProvider adapter={adapter}>
      <DataTableInfinite
        columns={columns}
        data={data}
        getRowId={(row) => row.id}
        totalRows={ROW_COUNT * 5}
        filterRows={ROW_COUNT * 5}
        totalRowsFetched={ROW_COUNT}
        hasNextPage={true}
        fetchNextPage={() => Promise.resolve()}
        virtualizeRows={virtualizeRows}
        tableId="virtual-test"
      />
    </DataTableStoreProvider>
  );
}

function mount(virtualizeRows?: boolean) {
  act(() => root.render(<Harness virtualizeRows={virtualizeRows} />));
}

/** Mounted data rows, identified by the id the table puts on each `<tr>`. */
function mountedRows() {
  return Array.from(
    container.querySelectorAll<HTMLElement>('tbody tr[id^="row-"]'),
  );
}

function spacer(position: "top" | "bottom") {
  return container.querySelector<HTMLElement>(
    `[data-virtual-spacer="${position}"]`,
  );
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);

  // jsdom has no layout: every rect is 0, which would make the virtualizer
  // measure each mounted row as 0px tall and expand the window to fit. Report
  // the heights the real table has instead: 37px rows under a 41px header
  // inside a 640px scroll container.
  originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    const height =
      this.tagName === "THEAD"
        ? 41
        : this.tagName === "TR"
          ? 37
          : this.tagName === "DIV"
            ? 640
            : 0;
    return {
      x: 0,
      y: 0,
      top: 0,
      left: 0,
      bottom: height,
      right: 0,
      width: 0,
      height,
      toJSON: () => ({}),
    } as DOMRect;
  };

  // Never fires, so the virtualizer keeps its initial viewport estimate
  // instead of jsdom's 0px container.
  originalResizeObserver = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;

  originalMatchMedia = window.matchMedia;
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  HTMLElement.prototype.getBoundingClientRect = originalRect;
  globalThis.ResizeObserver = originalResizeObserver;
  window.matchMedia = originalMatchMedia;
});

describe("DataTableInfinite row virtualization", () => {
  it("mounts every loaded row by default, with no spacers", () => {
    mount();

    expect(mountedRows()).toHaveLength(ROW_COUNT);
    expect(spacer("top")).toBeNull();
    expect(spacer("bottom")).toBeNull();
    expect(
      container.querySelector("table")?.getAttribute("aria-rowcount"),
    ).toBe(null);
  });

  it("mounts only a window of rows when virtualizeRows is on", () => {
    mount(true);

    const rows = mountedRows();
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThan(ROW_COUNT / 2);
    expect(rows[0]?.id).toBe("row-0");
    expect(container.querySelector("#row-199")).toBeNull();

    // The unmounted rows below the window are stood in for by a spacer, so
    // the scroll height still covers the full row set.
    const bottom = spacer("bottom");
    expect(bottom).not.toBeNull();
    expect(Number.parseFloat(bottom?.style.height ?? "0")).toBeGreaterThan(0);

    // Assistive tech is told the full size and where the window sits.
    expect(
      container.querySelector("table")?.getAttribute("aria-rowcount"),
    ).toBe(String(ROW_COUNT));
    expect(rows[0]?.getAttribute("aria-rowindex")).toBe("1");
  });

  it("keeps the Load More footer mounted below the window", () => {
    mount(true);

    const button = Array.from(container.querySelectorAll("button")).find(
      (element) => element.textContent?.includes("Load More"),
    );
    expect(button).toBeDefined();
    expect(button?.disabled).toBe(false);
  });

  it("keeps row selection and Enter key activation working in the window", () => {
    mount(true);

    const first = mountedRows()[0];
    expect(first?.dataset.state).toBeUndefined();

    act(() => {
      first?.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
    });
    expect(mountedRows()[0]?.dataset.state).toBe("selected");

    act(() => {
      mountedRows()[0]?.dispatchEvent(
        new window.KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
        }),
      );
    });
    expect(mountedRows()[0]?.dataset.state).toBeUndefined();
  });

  it("moves the mounted window when the container scrolls", async () => {
    mount(true);
    expect(container.querySelector("#row-0")).not.toBeNull();

    const scrollContainer = container.querySelector("table")?.parentElement;
    expect(scrollContainer).toBeTruthy();
    if (!scrollContainer) return;

    await act(async () => {
      scrollContainer.scrollTop = 37 * 120;
      scrollContainer.dispatchEvent(new window.Event("scroll"));
      // The virtualizer may schedule its update on the next frame.
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(container.querySelector("#row-0")).toBeNull();
    expect(container.querySelector("#row-120")).not.toBeNull();
    const top = spacer("top");
    expect(top).not.toBeNull();
    expect(Number.parseFloat(top?.style.height ?? "0")).toBeGreaterThan(0);
  });
});
