// @vitest-environment jsdom

import { DataTableContext } from "@dtf/registry/components/data-table/data-table-provider";
import { useMemoryAdapter } from "@dtf/registry/lib/store/adapters/memory";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import { act, type ContextType } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveButton, useLivePolling } from "./live-button";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const INTERVAL = 5_000;

let container: HTMLDivElement;
let root: Root;

function Probe({
  live,
  fetchPreviousPage,
}: {
  live: boolean;
  fetchPreviousPage: () => Promise<unknown>;
}) {
  useLivePolling(live, fetchPreviousPage, INTERVAL);
  return null;
}

function render(live: boolean, fetchPreviousPage: () => Promise<unknown>) {
  act(() =>
    root.render(<Probe live={live} fetchPreviousPage={fetchPreviousPage} />),
  );
}

/** A promise the test settles by hand. */
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("useLivePolling", () => {
  it("does not poll while live mode is off", async () => {
    const fetchPreviousPage = vi.fn(() => Promise.resolve());
    render(false, fetchPreviousPage);
    await act(() => vi.advanceTimersByTimeAsync(INTERVAL * 3));
    expect(fetchPreviousPage).not.toHaveBeenCalled();
  });

  it("polls at once, then every interval after each call settles", async () => {
    const fetchPreviousPage = vi.fn(() => Promise.resolve());
    render(true, fetchPreviousPage);
    expect(fetchPreviousPage).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(INTERVAL));
    expect(fetchPreviousPage).toHaveBeenCalledTimes(2);

    await act(() => vi.advanceTimersByTimeAsync(INTERVAL));
    expect(fetchPreviousPage).toHaveBeenCalledTimes(3);
  });

  it("keeps polling after a poll fails", async () => {
    const fetchPreviousPage = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(undefined);
    render(true, fetchPreviousPage);
    expect(fetchPreviousPage).toHaveBeenCalledTimes(1);

    await act(() => vi.advanceTimersByTimeAsync(INTERVAL));
    expect(fetchPreviousPage).toHaveBeenCalledTimes(2);
  });

  // Regression: a poll that resolved after live mode was turned off used to
  // schedule the next one, so polling never stopped.
  it("schedules nothing when live mode turns off while a poll is in flight", async () => {
    const pending = deferred();
    const fetchPreviousPage = vi.fn(() => pending.promise);
    render(true, fetchPreviousPage);
    expect(fetchPreviousPage).toHaveBeenCalledTimes(1);

    render(false, fetchPreviousPage);
    await act(async () => pending.resolve());
    await act(() => vi.advanceTimersByTimeAsync(INTERVAL * 3));

    expect(fetchPreviousPage).toHaveBeenCalledTimes(1);
  });

  it("schedules nothing when it unmounts while a poll is in flight", async () => {
    const pending = deferred();
    const fetchPreviousPage = vi.fn(() => pending.promise);
    render(true, fetchPreviousPage);

    act(() => root.unmount());
    await act(async () => pending.resolve());
    await act(() => vi.advanceTimersByTimeAsync(INTERVAL * 3));

    expect(fetchPreviousPage).toHaveBeenCalledTimes(1);
    // afterEach unmounts again; give it a fresh root.
    root = createRoot(container);
  });
});

describe("LiveButton", () => {
  const table = {
    getColumn: () => undefined,
    resetSorting: () => {},
  };

  function Live() {
    const live = useFilterState<Record<string, unknown>, unknown>(
      (s) => s.live,
    );
    return <output>{String(live === true)}</output>;
  }

  function Harness({ definition }: { definition: SchemaDefinition }) {
    const adapter = useMemoryAdapter(definition, { id: "live-test" });
    return (
      <DataTableStoreProvider adapter={adapter}>
        <DataTableContext.Provider
          value={{ table } as unknown as ContextType<typeof DataTableContext>}
        >
          <LiveButton />
          <Live />
        </DataTableContext.Provider>
      </DataTableStoreProvider>
    );
  }

  const isLive = () => container.querySelector("output")?.textContent;
  const toggle = () =>
    act(async () => {
      container.querySelector("button")!.click();
    });

  // Regression: an unsorted `field.multiSort()` is `[]`, which read as "the
  // table is sorted" and switched live mode off the moment it came on.
  it.each([
    ["field.sort()", field.sort()],
    ["field.multiSort()", field.multiSort()],
  ])("stays on with an unsorted %s", async (_name, sort) => {
    const { definition } = createSchema({ live: field.boolean(), sort });
    await act(async () => root.render(<Harness definition={definition} />));
    expect(isLive()).toBe("false");

    await toggle();
    expect(isLive()).toBe("true");

    await toggle();
    expect(isLive()).toBe("false");
  });
});
