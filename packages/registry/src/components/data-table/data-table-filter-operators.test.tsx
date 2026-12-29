// @vitest-environment jsdom

import { DataTableFilterCheckbox } from "@dtf/registry/components/data-table/data-table-filter-checkbox";
import { DataTableFilterOperator } from "@dtf/registry/components/data-table/data-table-filter-controls";
import { DataTableFilterInput } from "@dtf/registry/components/data-table/data-table-filter-input";
import { DataTableFilterResetButton } from "@dtf/registry/components/data-table/data-table-filter-reset-button";
import { DataTableFilterSlider } from "@dtf/registry/components/data-table/data-table-filter-slider";
import { DataTableContext } from "@dtf/registry/components/data-table/data-table-provider";
import { DataTableSheetContent } from "@dtf/registry/components/data-table/data-table-sheet/data-table-sheet-content";
import { DataTableSheetRowAction } from "@dtf/registry/components/data-table/data-table-sheet/data-table-sheet-row-action";
import type { DataTableFilterField } from "@dtf/registry/components/data-table/types";
import { operatorLabel } from "@dtf/registry/components/data-table/utils";
import {
  FILTER_OPERATORS,
  OPERATOR_PREFIXES,
} from "@dtf/registry/lib/delimiters";
import { StoreContext } from "@dtf/registry/lib/store/context";
import { field as schemaField } from "@dtf/registry/lib/store/schema/field";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import { act, type ContextType, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The sidebar controls next to a filter that carries an operator.
 *
 * Operators are typed in the command (`level:!error`, `latency:>=500`); the
 * sidebar has no control to pick one. What it must not do is break one: these
 * controls used to assume a plain value, so a negated list rendered as nothing
 * checked and the first click replaced it with a plain filter.
 *
 * The operator is shown once, outside the controls: its symbol in a chip
 * beside the filter's label (`DataTableFilterOperator`). A control only names
 * itself by the operator's words (`operatorLabel`) for assistive technology,
 * and draws nothing above itself, so setting an operator moves nothing.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

type Row = { level: string; host: string; latency: number };

let container: HTMLDivElement;
let root: Root;
const setFilterValue = vi.fn();

function render(filters: Record<string, unknown>, node: ReactNode) {
  const context = {
    table: {
      getColumn: () => ({
        setFilterValue,
        getFilterValue: () => Object.values(filters)[0],
        getFacetedUniqueValues: () => new Map(),
        getFacetedMinMaxValues: () => undefined,
      }),
    },
    columnFilters: Object.entries(filters).map(([id, value]) => ({
      id,
      value,
    })),
    isLoading: false,
  } as unknown as ContextType<typeof DataTableContext>;
  act(() =>
    root.render(
      <DataTableContext.Provider value={context}>
        {node}
      </DataTableContext.Provider>,
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  setFilterValue.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

const levelOptions = ["error", "warn", "info"].map((value) => ({
  label: value,
  value,
}));

function checkbox(value: string) {
  const box = container.querySelector<HTMLButtonElement>(
    `[id="level-${value}"]`,
  );
  if (!box) throw new Error(`no checkbox for ${value}`);
  return box;
}

function clickOn(element: Element) {
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

// The words a control under an operator is named by.
function groupName() {
  return (
    container.querySelector('[role="group"]')?.getAttribute("aria-label") ??
    null
  );
}

// Regression: the operator was a line above the control that came and went
// with it, and pushed the control down.
function lineAboveControl() {
  return container.querySelector(":scope > div > p");
}

describe("DataTableFilterOperator", () => {
  it.each(FILTER_OPERATORS)("shows %s as the command writes it", (operator) => {
    render(
      { level: { operator, value: ["error"] } },
      <DataTableFilterOperator value="level" />,
    );
    const chip = container.querySelector('[data-slot="filter-operator"]')!;
    expect(chip.querySelector('[aria-hidden="true"]')?.textContent).toBe(
      OPERATOR_PREFIXES[operator],
    );
    // In words for assistive technology and on hover.
    expect(chip.querySelector(".sr-only")?.textContent).toBe(
      operatorLabel(operator),
    );
    expect(chip.getAttribute("title")).toBe(operatorLabel(operator));
  });

  it.each([
    ["a plain filter", { level: ["error"] }],
    ["no filter", {}],
    ["another column's operator", { host: { operator: "not", value: "api" } }],
  ])("shows nothing for %s", (_name, filters) => {
    render(filters, <DataTableFilterOperator value="level" />);
    expect(container.querySelector('[data-slot="filter-operator"]')).toBeNull();
  });
});

describe("operatorLabel", () => {
  it.each([
    ["not", "is not"],
    ["is", "is exactly"],
    ["isNot", "is not exactly"],
    ["gt", "is greater than"],
    ["gte", "is at least"],
    ["lt", "is less than"],
    ["lte", "is at most"],
  ] as const)("words %s as %s", (operator, label) => {
    expect(operatorLabel(operator)).toBe(label);
  });

  it("has a wording for every operator", () => {
    for (const operator of FILTER_OPERATORS) {
      expect(operatorLabel(operator)).toMatch(/^is /);
    }
  });
});

describe("DataTableFilterCheckbox with a negated filter", () => {
  const field = (
    <DataTableFilterCheckbox<Row>
      type="checkbox"
      label="Level"
      value="level"
      options={levelOptions}
    />
  );

  it("marks the values under the operator and says it is a negation", () => {
    render({ level: { operator: "not", value: ["error", "warn"] } }, field);
    expect(checkbox("error").getAttribute("aria-checked")).toBe("true");
    expect(checkbox("warn").getAttribute("aria-checked")).toBe("true");
    expect(checkbox("info").getAttribute("aria-checked")).toBe("false");
    expect(groupName()).toBe("is not");
    expect(lineAboveControl()).toBeNull();
  });

  // Regression: `level:!success` drew a check on Success, the one level the
  // table did not show. Only a caption said otherwise.
  it("crosses out an excluded value instead of checking it", () => {
    render({ level: { operator: "not", value: ["error"] } }, field);
    const excluded = checkbox("error");
    expect(excluded.hasAttribute("data-excluded")).toBe(true);
    const classes = excluded.className.split(" ");
    // No check, no filled box: a cross drawn by the two pseudo-elements.
    expect(classes).toEqual(
      expect.arrayContaining([
        "[&_svg]:hidden",
        "bg-transparent!",
        "before:rotate-45",
        "after:-rotate-45",
      ]),
    );
    expect(checkbox("warn").hasAttribute("data-excluded")).toBe(false);
    expect(checkbox("warn").className).not.toContain("[&_svg]:hidden");
  });

  it("says nothing for a plain filter, and checks its values", () => {
    render({ level: ["error"] }, field);
    expect(checkbox("error").getAttribute("aria-checked")).toBe("true");
    expect(checkbox("error").hasAttribute("data-excluded")).toBe(false);
    expect(groupName()).toBeNull();
  });

  // Regression: `hidden group-hover:block` left no way to reach "only" from
  // the keyboard or on a touch screen.
  it("keeps the only button focusable, and shown without hover", () => {
    render({}, field);
    const only = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "only",
    )!;
    const classes = only.className.split(" ");
    expect(classes).not.toContain("hidden");
    expect(classes).toEqual(
      expect.arrayContaining([
        "opacity-0",
        "group-hover:opacity-100",
        "focus-visible:opacity-100",
        "[@media(hover:none)]:opacity-100",
      ]),
    );
    expect(only.className).not.toContain("transition-all");

    // Regression: "only" lay over the count with a blur behind it, and a
    // count wider than the word ("2.6k") showed around it. The count now
    // gives way instead, except on touch, where the two sit side by side.
    // Without a transition: a cross-fade showed both at once for a moment.
    const count = only.previousElementSibling!;
    expect(count.className).not.toContain("transition");
    expect(only.className).not.toMatch(/transition-\[[^\]]*opacity/);
    expect(count.className.split(" ")).toEqual(
      expect.arrayContaining([
        "[@media(hover:hover)]:group-hover:opacity-0",
        "[@media(hover:hover)]:group-has-[button:focus-visible]:opacity-0",
      ]),
    );
    expect(only.className).not.toContain("backdrop-blur");
    expect(only.closest(".group")!.className).toContain(
      "[@media(hover:none)]:pr-12",
    );

    clickOn(only);
    expect(setFilterValue).toHaveBeenLastCalledWith(["error"]);
  });

  // Regression: "only" went through the operator like a box does, so on
  // `level:!error` it wrote `!warn`: every level except the one asked for.
  it("writes a plain filter from only, under a negation too", () => {
    render({ level: { operator: "not", value: ["error"] } }, field);
    const only = [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "only",
    )[1]!;
    clickOn(only);
    expect(setFilterValue).toHaveBeenLastCalledWith(["warn"]);
  });

  it("keeps the operator when a value is added or removed", () => {
    render({ level: { operator: "not", value: ["error"] } }, field);
    clickOn(checkbox("warn"));
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: ["error", "warn"],
    });
  });

  it("clears the filter when the last value under the operator goes", () => {
    render({ level: { operator: "not", value: ["error"] } }, field);
    clickOn(checkbox("error"));
    expect(setFilterValue).toHaveBeenLastCalledWith(undefined);
  });

  it("writes a plain list for a plain filter, as before", () => {
    render({ level: ["error"] }, field);
    clickOn(checkbox("warn"));
    expect(setFilterValue).toHaveBeenLastCalledWith(["error", "warn"]);
  });
});

describe("DataTableFilterResetButton with an operator", () => {
  const field = (
    <DataTableFilterResetButton<Row>
      type="checkbox"
      label="Level"
      value="level"
      options={levelOptions}
    />
  );
  const count = () => container.querySelector("span")?.textContent ?? null;

  // Regression: `{ operator, value }` is not an array, so `level:!error,warn`
  // counted as 1 next to two marked boxes.
  it("counts the values under the operator", () => {
    render({ level: { operator: "not", value: ["error", "warn"] } }, field);
    expect(count()).toBe("2");
  });

  it("counts one for a single value under an operator", () => {
    render({ level: { operator: "isNot", value: "api" } }, field);
    expect(count()).toBe("1");
  });

  it("counts a plain list as before", () => {
    render({ level: ["error", "warn", "info"] }, field);
    expect(count()).toBe("3");
  });

  // Regression: the value under the operator was tested for truth, so
  // `latency:>=0` had no reset button while it filtered.
  it.each([
    ["a comparison with zero", { operator: "gte", value: 0 }],
    ["a slider's comparison with zero", { operator: "lte", value: [0] }],
    ["a plain zero", 0],
    ["false", [false]],
  ])("counts %s as one", (_, value) => {
    render({ level: value }, field);
    expect(count()).toBe("1");
  });

  it.each([
    ["no filter", undefined],
    ["an empty text", ""],
    ["an empty list", []],
  ])("is not there for %s", (_, value) => {
    render({ level: value }, field);
    expect(count()).toBeNull();
  });

  it("shows nothing without a filter", () => {
    render({}, field);
    expect(count()).toBeNull();
  });
});

describe("DataTableFilterInput with an operator", () => {
  const field = (
    <DataTableFilterInput<Row> type="input" label="Host" value="host" />
  );
  const input = () => container.querySelector<HTMLInputElement>("input#host")!;

  function type(text: string) {
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(input(), text);
      input().dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
  }

  const label = () =>
    container.querySelector('label[for="host"]')?.textContent ?? null;

  it("shows the text under the operator, and names the box by it", () => {
    render({ host: { operator: "isNot", value: "api" } }, field);
    expect(input().value).toBe("api");
    expect(label()).toBe("host is not exactly");
    expect(lineAboveControl()).toBeNull();
    // In words only: the prefix is the command's notation.
    expect(container.textContent).not.toContain("!=");
  });

  it("never writes the bare text over the operator value", () => {
    render({ host: { operator: "not", value: "api" } }, field);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    for (const [written] of setFilterValue.mock.calls) {
      expect(written).toEqual({ operator: "not", value: "api" });
    }
  });

  it("keeps the operator when the text is edited", () => {
    render({ host: { operator: "not", value: "api" } }, field);
    type("edge");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: "edge",
    });
  });

  it("clears the filter when the text is emptied", () => {
    render({ host: { operator: "not", value: "api" } }, field);
    type("");
    expect(setFilterValue).toHaveBeenLastCalledWith(null);
  });

  // Regression: only text was read, so a number column's `>500` was an
  // empty box.
  it("shows a number under an operator", () => {
    render({ host: { operator: "gt", value: 500 } }, field);
    expect(input().value).toBe("500");
    expect(label()).toBe("host is greater than");
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(setFilterValue).not.toHaveBeenCalled();
    type("600");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "gt",
      value: "600",
    });
  });

  it("writes the bare text for a plain filter, as before", () => {
    render({ host: "api" }, field);
    type("edge");
    expect(setFilterValue).toHaveBeenLastCalledWith("edge");
    expect(label()).toBe("host");
  });
});

describe("DataTableFilterSlider with a comparison", () => {
  const field = (
    <DataTableFilterSlider<Row>
      type="slider"
      label="Latency"
      value="latency"
      min={0}
      max={5000}
    />
  );
  const bounds = () =>
    ["min-latency", "max-latency"].map(
      (id) => container.querySelector<HTMLInputElement>(`input#${id}`)!.value,
    );

  it.each([
    ["gte", [500], ["500", "5000"]],
    ["gt", 500, ["500", "5000"]],
    ["lte", [500], ["0", "500"]],
    ["lt", [500], ["0", "500"]],
  ])(
    "shows %s as a range and leaves the filter alone",
    (operator, value, shown) => {
      render({ latency: { operator, value } }, field);
      act(() => {
        vi.advanceTimersByTime(2000);
      });
      expect(bounds()).toEqual(shown);
      expect(setFilterValue).not.toHaveBeenCalled();
    },
  );

  // Regression: `latency:<=500` over rows from 603 up showed 603 to 500.
  it.each([
    ["lte", [-5], ["-5", "-5"]],
    ["lt", [-5], ["-5", "-5"]],
    ["gte", [9000], ["9000", "9000"]],
    ["gt", [9000], ["9000", "9000"]],
  ])(
    "never shows %s as a range that runs backwards",
    (operator, value, shown) => {
      render({ latency: { operator, value } }, field);
      expect(bounds()).toEqual(shown);
    },
  );

  it.each([
    ["gte", "is at least"],
    ["gt", "is greater than"],
    ["lte", "is at most"],
    ["lt", "is less than"],
  ])(
    "names the range by %s, which shows both the same way",
    (operator, label) => {
      render({ latency: { operator, value: [500] } }, field);
      expect(groupName()).toBe(label);
      expect(lineAboveControl()).toBeNull();
    },
  );

  // Regression: a slider that was open before the filter was set (typed in
  // the command, or restored by the browser's back button) kept the full
  // range on screen.
  it.each([
    ["a comparison", { operator: "gte", value: [900] }, ["900", "5000"]],
    ["a plain range", [100, 500], ["100", "500"]],
  ])("shows %s that arrives after it mounted", (_name, value, shown) => {
    render({}, field);
    expect(bounds()).toEqual(["0", "5000"]);
    render({ latency: value }, field);
    expect(bounds()).toEqual(shown);
    // And goes with it, without writing the range it showed back.
    render({}, field);
    expect(bounds()).toEqual(["0", "5000"]);
    act(() => {
      vi.advanceTimersByTime(2000);
    });
    expect(bounds()).toEqual(["0", "5000"]);
    expect(setFilterValue).not.toHaveBeenCalled();
  });

  it("says nothing for a plain range", () => {
    render({ latency: [100, 500] }, field);
    expect(groupName()).toBeNull();
  });

  it("writes a plain range once a bound is edited", () => {
    render({ latency: { operator: "gte", value: [500] } }, field);
    const min = container.querySelector<HTMLInputElement>("input#min-latency")!;
    const setValue = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    act(() => {
      setValue?.call(min, "700");
      min.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(setFilterValue).toHaveBeenLastCalledWith([700, 5000]);
  });

  it("still writes a plain range back, as before", () => {
    render({ latency: [100, 500] }, field);
    act(() => {
      vi.advanceTimersByTime(600);
    });
    expect(bounds()).toEqual(["100", "500"]);
    expect(setFilterValue).toHaveBeenLastCalledWith([100, 500]);
  });
});

describe("DataTableSheetRowAction next to a negated filter", () => {
  const filterFields: DataTableFilterField<Row>[] = [
    { label: "Level", value: "level", type: "checkbox", options: levelOptions },
  ];

  function include(current: unknown) {
    const column = { setFilterValue, getFilterValue: () => current };
    act(() =>
      root.render(
        <DataTableSheetRowAction<Row, DataTableFilterField<Row>>
          fieldValue="level"
          filterFields={filterFields}
          value="warn"
          table={{ getColumn: () => column } as never}
        >
          warn
        </DataTableSheetRowAction>,
      ),
    );
    const trigger = container.querySelector("button")!;
    act(() => {
      trigger.dispatchEvent(
        new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
      );
    });
    const item = [...document.body.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent?.includes("Include"),
    );
    if (!item) throw new Error("no Include item");
    clickOn(item);
  }

  it("replaces it with a plain filter instead of throwing", () => {
    include({ operator: "not", value: ["error"] });
    expect(setFilterValue).toHaveBeenLastCalledWith(["warn"]);
  });

  it("adds to a plain filter, as before", () => {
    include(["error"]);
    expect(setFilterValue).toHaveBeenLastCalledWith(["error", "warn"]);
  });
});

describe("DataTableSheetRowAction with operators enabled", () => {
  const filterFields: DataTableFilterField<Row>[] = [
    { label: "Level", value: "level", type: "checkbox", options: levelOptions },
    { label: "Host", value: "host", type: "input" },
    { label: "Latency", value: "latency", type: "slider", min: 0, max: 5000 },
  ];

  // What `generateFilterSchema(…, { operators: FILTER_OPERATORS })` builds:
  // each field with the operators its filter type takes.
  const schema: SchemaDefinition = {
    level: schemaField.withOperators(schemaField.array(schemaField.string()), [
      "not",
    ]),
    host: schemaField.withOperators(schemaField.string(), [
      "not",
      "is",
      "isNot",
    ]),
    latency: schemaField.withOperators(
      schemaField.array(schemaField.number()),
      ["gt", "gte", "lt", "lte"],
    ),
  };

  const plainSchema: SchemaDefinition = {
    level: schemaField.array(schemaField.string()),
    host: schemaField.string(),
    latency: schemaField.array(schemaField.number()),
  };

  function open(
    fieldValue: keyof Row,
    value: string | number,
    {
      current,
      store = schema,
    }: { current?: unknown; store?: SchemaDefinition | null } = {},
  ) {
    const column = { setFilterValue, getFilterValue: () => current };
    const action = (
      <DataTableSheetRowAction<Row, DataTableFilterField<Row>>
        fieldValue={fieldValue}
        filterFields={filterFields}
        value={value}
        table={{ getColumn: () => column } as never}
      >
        {String(value)}
      </DataTableSheetRowAction>
    );
    // A menu left open by the last call would be closed by this click.
    act(() => root.render(null));
    act(() =>
      root.render(
        store ? (
          <StoreContext.Provider
            value={{ schema: store, tableId: "test", adapter: {} as never }}
          >
            {action}
          </StoreContext.Provider>
        ) : (
          action
        ),
      ),
    );
    act(() => {
      container
        .querySelector("button")!
        .dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
        );
    });
  }

  function items() {
    return [...document.body.querySelectorAll('[role="menuitem"]')];
  }

  // The words of each item, without the operator's symbol beside them.
  function labels() {
    return items().map((item) => {
      const copy = item.cloneNode(true) as Element;
      copy.querySelector('[data-slot="dropdown-menu-shortcut"]')?.remove();
      return copy.textContent;
    });
  }

  function choose(label: string) {
    const item = items()[labels().indexOf(label)];
    if (!item) throw new Error(`no "${label}" item`);
    clickOn(item);
  }

  it("offers an exact match and an exclusion on a text input", () => {
    open("host", "acme-shop.com");
    expect(labels()).toEqual(["Include", "Exact", "Exclude", "Copy value"]);

    choose("Exact");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "is",
      value: "acme-shop.com",
    });
  });

  it("excludes the value of a text input", () => {
    open("host", "acme-shop.com");
    choose("Exclude");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: "acme-shop.com",
    });
  });

  it("shows each operator in the command's notation", () => {
    open("host", "acme-shop.com");
    expect(
      items().map(
        (item) =>
          item.querySelector('[data-slot="dropdown-menu-shortcut"]')
            ?.textContent ?? null,
      ),
    ).toEqual([null, "=", "!", null]);
  });

  it("starts a negated list from a checkbox value", () => {
    open("level", "warn", { current: ["error"] });
    expect(labels()).toEqual(["Include", "Exclude", "Copy value"]);

    choose("Exclude");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: ["warn"],
    });
  });

  it("adds to a negated list that is already there", () => {
    open("level", "warn", { current: { operator: "not", value: ["error"] } });
    choose("Exclude");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: ["error", "warn"],
    });
  });

  it("writes a comparison from a slider value, not a range", () => {
    open("latency", 974);
    choose("Less or equal than");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "lte",
      value: [974],
    });

    open("latency", 974);
    choose("Greater or equal than");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "gte",
      value: [974],
    });
  });

  it("offers comparisons on a number input", () => {
    open("host", 974, {
      store: {
        host: schemaField.withOperators(schemaField.number(), [
          "not",
          "gt",
          "gte",
          "lt",
          "lte",
        ]),
      },
    });
    expect(labels()).toEqual([
      "Include",
      "Exclude",
      "At most",
      "At least",
      "Copy value",
    ]);

    choose("At least");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "gte",
      value: 974,
    });
  });

  it("only offers the operators the field takes", () => {
    open("host", "acme-shop.com", {
      store: { host: schemaField.withOperators(schemaField.string(), ["not"]) },
    });
    expect(labels()).toEqual(["Include", "Exclude", "Copy value"]);
  });

  it("leaves out an operator the value cannot take", () => {
    // every operator on a text field, as a hand-written schema may list them
    open("host", "acme-shop.com", {
      store: {
        host: schemaField.withOperators(schemaField.string(), FILTER_OPERATORS),
      },
    });
    expect(labels()).toEqual(["Include", "Exact", "Exclude", "Copy value"]);
  });

  it.each([
    ["a schema without operators", plainSchema],
    ["no store provider", null],
  ])("keeps the plain menu with %s", (_, store) => {
    open("host", "acme-shop.com", { store });
    expect(labels()).toEqual(["Include", "Copy value"]);

    open("level", "warn", { store });
    expect(labels()).toEqual(["Include", "Copy value"]);

    open("latency", 974, { store });
    choose("Less or equal than");
    expect(setFilterValue).toHaveBeenLastCalledWith([0, 974]);
  });
});

// Regression: the sheet handed an array column to its menu as the members
// joined (`"a,b"`), which is no member of any row: including it matched
// nothing and excluding it left the row in.
describe("DataTableSheetContent on an array column", () => {
  type Tagged = { tags: string[] };
  const filterFields: DataTableFilterField<Tagged>[] = [
    { label: "Tags", value: "tags", type: "checkbox" },
  ];
  const schema: SchemaDefinition = {
    tags: schemaField.withOperators(schemaField.array(schemaField.string()), [
      "not",
    ]),
  };

  function choose(label: string, current?: unknown) {
    const column = { setFilterValue, getFilterValue: () => current };
    act(() =>
      root.render(
        <StoreContext.Provider
          value={{ schema, tableId: "test", adapter: {} as never }}
        >
          <DataTableSheetContent<Tagged, unknown>
            data={{ tags: ["a", "b"] }}
            table={{ getColumn: () => column } as never}
            fields={[{ id: "tags", label: "Tags", type: "checkbox" }]}
            filterFields={filterFields}
          />
        </StoreContext.Provider>,
      ),
    );
    act(() => {
      container
        .querySelector("button")!
        .dispatchEvent(
          new MouseEvent("pointerdown", { bubbles: true, button: 0 }),
        );
    });
    const item = [...document.body.querySelectorAll('[role="menuitem"]')].find(
      (el) => el.textContent?.startsWith(label),
    );
    if (!item) throw new Error(`no "${label}" item`);
    clickOn(item);
  }

  it("excludes each member, not the list as one text", () => {
    choose("Exclude");
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: ["a", "b"],
    });
  });

  it("adds the members a negated list does not have yet", () => {
    choose("Exclude", { operator: "not", value: ["b", "c"] });
    expect(setFilterValue).toHaveBeenLastCalledWith({
      operator: "not",
      value: ["b", "c", "a"],
    });
  });

  it("includes each member", () => {
    choose("Include", ["b"]);
    expect(setFilterValue).toHaveBeenLastCalledWith(["b", "a"]);
  });
});
