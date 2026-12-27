// @vitest-environment jsdom

import { useNuqsAdapter } from "@dtf/registry/lib/store/adapters/nuqs";
import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type State = { sort: { id: string; desc: boolean }[] };
const schema = createSchema({ sort: field.multiSort() });

let container: HTMLDivElement;
let root: Root;
let adapter: ReturnType<typeof useNuqsAdapter<State>>;
let urls: string[];

function Probe() {
  adapter = useNuqsAdapter<State>(schema.definition, {
    id: "test",
    throttleMs: 0,
  });
  return null;
}

function render(searchParams: string) {
  act(() =>
    root.render(
      <NuqsTestingAdapter
        searchParams={searchParams}
        onUrlUpdate={(event) => {
          urls.push(event.queryString);
        }}
      >
        <Probe />
      </NuqsTestingAdapter>,
    ),
  );
}

beforeEach(() => {
  urls = [];
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useNuqsAdapter with field.multiSort()", () => {
  it("reads a list from the URL, and an empty list from none", () => {
    render("?sort=latency.desc,date.asc");
    expect(adapter.getSnapshot().state.sort).toEqual([
      { id: "latency", desc: true },
      { id: "date", desc: false },
    ]);
    act(() => root.unmount());
    root = createRoot(container);
    render("");
    expect(adapter.getSnapshot().state.sort).toEqual([]);
  });

  it("writes the list with a bare comma, one sort as the single form, and none as no parameter", async () => {
    render("");
    const write = async (sort: State["sort"]) => {
      await act(async () => {
        adapter.setState({ sort });
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      return urls.at(-1);
    };
    expect(
      await write([
        { id: "latency", desc: true },
        { id: "date", desc: false },
      ]),
    ).toBe("?sort=latency.desc,date.asc");
    expect(await write([{ id: "latency", desc: true }])).toBe(
      "?sort=latency.desc",
    );
    // Not `?sort=`.
    expect(await write([])).toBe("");
  });
});
