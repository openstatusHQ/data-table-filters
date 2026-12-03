// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLivePolling } from "./live-button";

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
