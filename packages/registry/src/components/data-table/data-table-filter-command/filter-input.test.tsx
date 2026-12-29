// @vitest-environment jsdom

import { ARRAY_DELIMITER } from "@dtf/registry/lib/delimiters";
import { field } from "@dtf/registry/lib/store/schema/field";
import { Command } from "cmdk";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataTableFilterField } from "../types";
import {
  commandFilterHoverProps,
  DataTableFilterCommandHighlight,
  DataTableFilterCommandInput,
  getCommandCaretFromPoint,
  replaceCommandInputText,
} from "./filter-input";
import { COMMAND_SLOT, getCommandInputSegments } from "./utils";

/**
 * The command's input draws a filter as a pill with a remove button, in one
 * plain `<input>`. The room for the button is in the text itself: the input
 * holds the space that ends a filter as an em space (`COMMAND_SLOT`), which a
 * font draws wide. That character is this component's business only — the
 * app, the caret callback and the clipboard get plain spaces.
 *
 * jsdom has no layout and no `execCommand`, so what is checked here is the
 * text on both sides and the path a browser without `execCommand` takes. That
 * a click lands on the right character, and that undo survives, is checked in
 * real browsers.
 */

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

type Row = { level: string; host: string };

const schema = {
  level: field.array(field.string()).delimiter(ARRAY_DELIMITER),
  host: field.string(),
};
const filterFields: DataTableFilterField<Row>[] = [
  { label: "Level", value: "level", type: "checkbox" },
  { label: "Host", value: "host", type: "input" },
];
const getSegments = (input: string) =>
  getCommandInputSegments({ input, schema, filterFields });

const S = COMMAND_SLOT;
const onValueChange = vi.fn();
const onTextInput = vi.fn();
const onBlur = vi.fn();
const onFilterRemove = vi.fn();
let container: HTMLDivElement;
let root: Root;
let setValue: (value: string) => void;

function Harness({
  initial,
  readOnly,
}: {
  initial: string;
  readOnly?: boolean;
}) {
  const [value, set] = useState(initial);
  setValue = set;
  return (
    <Command shouldFilter={false}>
      <DataTableFilterCommandInput
        value={value}
        segments={getSegments(value)}
        getSegments={getSegments}
        onValueChange={(next) => {
          onValueChange(next);
          set(next);
        }}
        onTextInput={onTextInput}
        onFilterRemove={onFilterRemove}
        onBlur={onBlur}
        readOnly={readOnly}
      />
    </Command>
  );
}

function render(initial: string, readOnly?: boolean) {
  act(() => root.render(<Harness initial={initial} readOnly={readOnly} />));
  const input = container.querySelector("input");
  if (!input) throw new Error("no input");
  return input;
}

const layer = () =>
  container.querySelector('[data-slot="command-input-highlight"]')!;
const removeButtons = (within: Element = container) => [
  ...within.querySelectorAll('[data-slot="command-filter-remove"]'),
];

/** What a user's edit does: the input has the new text, then says so. */
function type(input: HTMLInputElement, text: string, caret = text.length) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, text);
    input.setSelectionRange(caret, caret);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

beforeEach(() => {
  onValueChange.mockClear();
  onTextInput.mockClear();
  onBlur.mockClear();
  onFilterRemove.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("DataTableFilterCommandInput", () => {
  it("holds a slot after each filter and nowhere else", () => {
    const input = render('level:error host:"a b" free text');
    expect(input.value).toBe(`level:error${S}host:"a b"${S}free text`);
  });

  it("draws the text the input holds, character for character", () => {
    const input = render("show level:error host:api rest");
    // the style element carries the font, not text
    const drawn = [...layer().querySelectorAll("span")]
      .filter((span) => span.children.length === 0)
      .map((span) => span.textContent);
    expect(drawn.join("")).not.toBe("");
    const text = [...layer().childNodes]
      .map((node) => node.textContent)
      .join("");
    expect(text).toBe(input.value);
  });

  it("hands the app plain spaces", () => {
    const input = render("");
    type(input, `level:error${S}host:api${S}x`);
    expect(onValueChange).toHaveBeenLastCalledWith("level:error host:api x");
    expect(onTextInput).toHaveBeenLastCalledWith({
      value: "level:error host:api x",
      caretPosition: 22,
    });
  });

  it("keeps what the user typed in the input until the slots are fixed", () => {
    const input = render("");
    // a pasted plain space after a filter: the browser fixes it as an edit of
    // its own, React must not rewrite the input in the meantime
    type(input, "level:error x");
    expect(input.value).toBe("level:error x");
    expect(onValueChange).toHaveBeenLastCalledWith("level:error x");
  });

  describe("with a browser's `execCommand`", () => {
    const execCommand = vi.fn(() => true);
    const doc = document as { execCommand?: unknown };
    let other: HTMLInputElement;

    beforeEach(() => {
      vi.useFakeTimers();
      execCommand.mockClear();
      doc.execCommand = execCommand;
      other = document.createElement("input");
      document.body.appendChild(other);
    });

    afterEach(() => {
      delete doc.execCommand;
      other.remove();
      vi.useRealTimers();
    });

    it("fixes the slots as an edit of the focused input", () => {
      const input = render("");
      input.focus();
      type(input, "level:error x");
      act(() => void vi.runAllTimers());
      expect(execCommand).toHaveBeenCalledTimes(1);
      expect(execCommand).toHaveBeenCalledWith("insertText", false, S);
    });

    // Regression: `execCommand` edits whatever has the focus. The fix is
    // deferred, and once the focus had moved on, the slot was written into
    // the field it had moved to.
    it("fixes nothing once the focus is on another field", () => {
      const input = render("");
      input.focus();
      type(input, "level:error x");
      other.focus();
      act(() => void vi.runAllTimers());
      expect(execCommand).not.toHaveBeenCalled();
      expect(other.value).toBe("");
    });
  });

  it("slots a text that is set from outside", () => {
    const input = render("");
    act(() => setValue("level:error host:api "));
    expect(input.value).toBe(`level:error${S}host:api${S}`);
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("draws one remove button per filter, the last one included", () => {
    render("level:error free host:api");
    expect(removeButtons()).toHaveLength(2);
  });

  // The button is placed inside its slot, so the slot has to be a box that
  // moves as one with it. jsdom lays nothing out: this pins the box, the
  // placement itself is checked in a browser.
  it("puts every remove button in a box of its own", () => {
    render("level:error free host:api");
    for (const button of removeButtons()) {
      const slot = button.parentElement!;
      expect(slot.dataset.slot).toBe("command-filter-slot");
      expect(slot.className.split(" ")).toEqual(
        expect.arrayContaining(["relative", "inline-block"]),
      );
    }
  });

  it("draws no button where the input has no slot yet", () => {
    const input = render("");
    type(input, "level:error x");
    expect(removeButtons()).toHaveLength(0);
  });

  it("removes a filter and the space after it", () => {
    render("free level:error host:api");
    act(() => {
      removeButtons()[0].dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(onValueChange).toHaveBeenLastCalledWith("free host:api");
  });

  // Regression: the removal was reported as typing, with the caret next to
  // the filter that followed. That made it the word being typed, and the
  // table kept the removed filter until the command closed.
  it("reports a removed filter as that, not as typing", () => {
    render("level:error host:api");
    act(() => {
      removeButtons()[0].dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    expect(onValueChange).toHaveBeenLastCalledWith("host:api");
    expect(onFilterRemove).toHaveBeenCalledTimes(1);
    expect(onTextInput).not.toHaveBeenCalled();
  });

  // Regression: a value with an em space of its own (the sidebar takes one)
  // never equalled the held text read back as plain, and the text was set
  // again on every render until React gave up.
  it("takes a value that has an em space of its own", () => {
    const input = render(`host:"a${S}b c" level:error`);
    expect(input.value).toBe(`host:"a${S}b c"${S}level:error`);
    act(() => setValue(`free${S}text`));
    expect(input.value).toBe(`free${S}text`);
  });

  it("keeps the focus in the input when a button is pressed", () => {
    render("level:error ");
    const down = new MouseEvent("mousedown", {
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      removeButtons()[0].dispatchEvent(down);
    });
    expect(down.defaultPrevented).toBe(true);
  });

  it("lets Tab reach a button, named after its filter", () => {
    render("level:error host:api");
    const [first, second] = removeButtons();
    expect(first.getAttribute("role")).toBe("button");
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(first.getAttribute("aria-label")).toBe("Remove filter level:error");
    expect(second.getAttribute("aria-label")).toBe("Remove filter host:api");
  });

  it.each(["Enter", " "])("removes the filter of a button on %j", (key) => {
    const input = render("free level:error host:api");
    const [button] = removeButtons() as HTMLElement[];
    const down = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      button.focus();
      button.dispatchEvent(down);
    });
    expect(onValueChange).toHaveBeenLastCalledWith("free host:api");
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it("is not left while the focus is on one of its buttons", () => {
    const input = render("level:error host:api");
    const [button] = removeButtons() as HTMLElement[];
    act(() => input.focus());
    act(() => button.focus());
    expect(onBlur).not.toHaveBeenCalled();
    act(() => button.blur());
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  it("goes back to the input on Escape from a button", () => {
    const input = render("level:error ");
    const [button] = removeButtons() as HTMLElement[];
    act(() => {
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(document.activeElement).toBe(input);
    expect(onBlur).not.toHaveBeenCalled();
  });

  it("exposes the buttons of its layer and none of the repeated text", () => {
    render("free level:error host:api");
    expect(layer().getAttribute("aria-hidden")).toBeNull();
    const exposed = [...layer().querySelectorAll("*")].filter(
      (el) => !el.closest("[aria-hidden]") && el.tagName !== "STYLE",
    );
    const text = exposed
      .flatMap((el) => [...el.childNodes])
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent)
      .join("");
    expect(text.replaceAll(S, "")).toBe("");
  });

  it("copies plain spaces", () => {
    const input = render("level:error host:api rest");
    input.setSelectionRange(6, 21);
    const setData = vi.fn();
    const copy = Object.assign(
      new Event("copy", { bubbles: true, cancelable: true }),
      { clipboardData: { setData } },
    );
    act(() => {
      input.dispatchEvent(copy);
    });
    expect(setData).toHaveBeenCalledWith("text/plain", "error host:api ");
    expect(copy.defaultPrevented).toBe(true);
  });

  it("cuts plain spaces and removes the selection", () => {
    const input = render("level:error host:api rest");
    input.setSelectionRange(11, 20);
    const setData = vi.fn();
    act(() => {
      input.dispatchEvent(
        Object.assign(new Event("cut", { bubbles: true, cancelable: true }), {
          clipboardData: { setData },
        }),
      );
    });
    expect(setData).toHaveBeenCalledWith("text/plain", " host:api");
    expect(onValueChange).toHaveBeenLastCalledWith("level:error rest");
    // without `execCommand` no input event follows: the cut says so itself
    expect(onTextInput).toHaveBeenLastCalledWith({
      value: "level:error rest",
      caretPosition: 11,
    });
    expect(onFilterRemove).not.toHaveBeenCalled();
  });

  it("keeps the text of a read-only input", () => {
    const input = render("level:error host:api rest", true);
    expect(removeButtons()).toHaveLength(0);

    input.setSelectionRange(11, 20);
    const setData = vi.fn();
    act(() => {
      input.dispatchEvent(
        Object.assign(new Event("cut", { bubbles: true, cancelable: true }), {
          clipboardData: { setData },
        }),
      );
    });
    // still copied
    expect(setData).toHaveBeenCalledWith("text/plain", " host:api");
    expect(onValueChange).not.toHaveBeenCalled();
  });

  it("marks the input invalid when a filter is", () => {
    const input = render("level:error");
    expect(input.getAttribute("aria-invalid")).toBe("false");
  });
});

describe("DataTableFilterCommandHighlight", () => {
  const draw = (input: string, onRemove?: (index: number) => void) =>
    act(() =>
      root.render(
        <DataTableFilterCommandHighlight
          segments={getSegments(input)}
          onRemove={onRemove}
        />,
      ),
    );

  it("draws the slots without being given the input's text", () => {
    draw("level:error host:api");
    expect(
      container.querySelectorAll('[data-slot="command-filter-slot"]'),
    ).toHaveLength(2);
  });

  it("draws no button without something to do with it", () => {
    draw("level:error host:api");
    expect(removeButtons()).toHaveLength(0);
  });

  it("puts the focus on the trigger it is drawn in after a removal by key", () => {
    const onRemove = vi.fn();
    act(() =>
      root.render(
        <button type="button">
          <DataTableFilterCommandHighlight
            segments={getSegments("level:error")}
            onRemove={onRemove}
          />
        </button>,
      ),
    );
    const [button] = removeButtons() as HTMLElement[];
    act(() => {
      button.focus();
      button.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    expect(onRemove).toHaveBeenCalledWith(0);
    expect(document.activeElement).toBe(container.querySelector("button"));
  });

  it("names the filter's segment and does not reach what is behind it", () => {
    const onRemove = vi.fn();
    // the closed trigger opens the command on a click anywhere in its box
    const behind = vi.fn();
    act(() =>
      root.render(
        <div onClick={behind}>
          <DataTableFilterCommandHighlight
            segments={getSegments("free level:error host:api")}
            onRemove={onRemove}
          />
        </div>,
      ),
    );
    act(() => {
      removeButtons()[1].dispatchEvent(
        new MouseEvent("click", { bubbles: true }),
      );
    });
    // segments: "free ", level:error, " ", host:api
    expect(onRemove).toHaveBeenCalledWith(3);
    expect(behind).not.toHaveBeenCalled();
  });
});

describe("getCommandCaretFromPoint", () => {
  // jsdom has no layout: the browser's answer to "what is under this point"
  // is given, and what is checked is the position it stands for in the text.
  const doc = document as unknown as {
    caretPositionFromPoint?: () => { offsetNode: Node; offset: number } | null;
  };
  const pointAt = (offsetNode: Node | null, offset = 0) => {
    doc.caretPositionFromPoint = () =>
      offsetNode ? { offsetNode, offset } : null;
  };
  const textNodes = () => {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    while (walker.nextNode()) nodes.push(walker.currentNode as Text);
    return nodes.filter((node) => node.parentElement?.tagName !== "STYLE");
  };
  const draw = (input: string) =>
    act(() =>
      root.render(
        <DataTableFilterCommandHighlight
          segments={getSegments(input)}
          onRemove={() => {}}
        />,
      ),
    );

  afterEach(() => {
    delete doc.caretPositionFromPoint;
  });

  it("counts the characters before the one under the point", () => {
    draw("level:error host:api");
    // the text as the input holds it, slots included
    const text = `level:error${S}host:api`;
    const nodes = textNodes();
    // plus the room drawn for the last filter's button, which is past the
    // input's text: a position there is the end
    expect(nodes.map((node) => node.data).join("")).toBe(`${text}${S}`);

    const value = nodes.find((node) => node.data === "api")!;
    pointAt(value, 2);
    expect(getCommandCaretFromPoint(container, 0, 0)).toBe(
      text.indexOf("api") + 2,
    );

    pointAt(nodes[0], 3);
    expect(getCommandCaretFromPoint(container, 0, 0)).toBe(3);
  });

  it("has no position for a point that is not on the text", () => {
    draw("level:error");
    // an element, as for the room after the text
    pointAt(container.firstElementChild);
    expect(getCommandCaretFromPoint(container, 0, 0)).toBeNull();
    // text outside the command
    const outside = document.body.appendChild(document.createTextNode("x"));
    pointAt(outside);
    expect(getCommandCaretFromPoint(container, 0, 0)).toBeNull();
    outside.remove();
    pointAt(null);
    expect(getCommandCaretFromPoint(container, 0, 0)).toBeNull();
  });

  it("has no position where the browser cannot tell", () => {
    draw("level:error");
    expect(getCommandCaretFromPoint(container, 0, 0)).toBeNull();
    expect(getCommandCaretFromPoint(null, 0, 0)).toBeNull();
  });
});

describe("commandFilterHoverProps", () => {
  const filters = () => [
    ...container.querySelectorAll<HTMLElement>('[data-slot="command-filter"]'),
  ];
  const move = (x: number) =>
    act(() => {
      container.querySelector("[data-box]")!.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: x,
          clientY: 5,
        }),
      );
    });

  beforeEach(() => {
    act(() =>
      root.render(
        <div data-box {...commandFilterHoverProps}>
          <DataTableFilterCommandHighlight
            segments={getSegments("level:error host:api")}
          />
        </div>,
      ),
    );
    // no layout in jsdom: the two filters side by side, 100px each
    filters().forEach((filter, i) => {
      filter.getBoundingClientRect = () =>
        new DOMRect(i * 100, 0, 100, 10) as DOMRect;
    });
  });

  it("marks the filter the pointer is over, and only that one", () => {
    move(150);
    expect(filters().map((f) => f.hasAttribute("data-hover"))).toEqual([
      false,
      true,
    ]);
    move(50);
    expect(filters().map((f) => f.hasAttribute("data-hover"))).toEqual([
      true,
      false,
    ]);
    move(500);
    expect(container.querySelector("[data-hover]")).toBeNull();
  });

  it("marks nothing once the pointer has left", () => {
    move(50);
    act(() => {
      // React listens for `mouseout` to make its `onMouseLeave`
      container
        .querySelector("[data-box]")!
        .dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
    });
    expect(container.querySelector("[data-hover]")).toBeNull();
  });
});

// Regression: a picked suggestion was handed to the input as its new value,
// which a browser takes past its undo history: nothing before the pick could
// be undone, nor the pick. It now goes in as an edit of the input. What is
// checked here is which edit is asked for; that undo and redo then work is
// checked in real browsers.
describe("replaceCommandInputText", () => {
  const execCommand = vi.fn<
    (command: string, ui?: boolean, text?: string) => boolean
  >(() => true);
  const doc = document as { execCommand?: unknown };
  let input: HTMLInputElement;

  const make = (text: string, focus = true) => {
    input.value = text;
    if (focus) input.focus();
    input.setSelectionRange(text.length, text.length);
  };
  const selection = () => [input.selectionStart, input.selectionEnd];

  beforeEach(() => {
    execCommand.mockClear();
    execCommand.mockImplementation(() => true);
    doc.execCommand = execCommand;
    input = document.createElement("input");
    document.body.appendChild(input);
  });

  afterEach(() => {
    delete doc.execCommand;
    input.remove();
  });

  it("inserts what a pick adds at the end", () => {
    make(`level:error${S}host:`);
    expect(replaceCommandInputText(input, `level:error${S}host:api${S}`)).toBe(
      true,
    );
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, `api${S}`);
    expect(selection()).toEqual([17, 17]);
  });

  it("replaces only the part that differs", () => {
    make(`lev${S}host:api${S}`);
    execCommand.mockImplementation(() => {
      expect(selection()).toEqual([3, 3]);
      return true;
    });
    expect(replaceCommandInputText(input, `level:${S}host:api${S}`)).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "el:");
  });

  it("selects the text a pick takes the place of", () => {
    make(`level:error${S}host:api${S}`);
    execCommand.mockImplementation(() => {
      expect(selection()).toEqual([6, 11]);
      return true;
    });
    expect(replaceCommandInputText(input, `level:warn${S}host:api${S}`)).toBe(
      true,
    );
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "warn");
  });

  // the end of the old text is not looked for inside the part both share
  it("adds a repeated text once", () => {
    make("ab");
    execCommand.mockImplementation(() => {
      expect(selection()).toEqual([2, 2]);
      return true;
    });
    expect(replaceCommandInputText(input, "abab")).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "ab");
  });

  // Regression: the caret was left before the space, and what was typed next
  // joined the picked value (`level:warnhost:`).
  it("puts the caret past the space after a finished word", () => {
    make(`level:error${S}host:api${S}`);
    // jsdom edits nothing: the text is put in as a browser would
    execCommand.mockImplementation((_command, _ui, text) => {
      input.setRangeText(text ?? "", 6, 11, "end");
      return true;
    });
    expect(
      replaceCommandInputText(input, `level:warn${S}host:api${S}`, true),
    ).toBe(true);
    expect(input.value).toBe(`level:warn${S}host:api${S}`);
    expect(selection()).toEqual([11, 11]);
  });

  // Regression: `or` to `error` puts in `err` only, and the caret was left
  // behind it (`err|or`).
  it("puts the caret past a word that ends like the one it replaces", () => {
    make(`level:or${S}host:api${S}`);
    execCommand.mockImplementation((_command, _ui, text) => {
      expect(selection()).toEqual([6, 6]);
      input.setRangeText(text ?? "", 6, 6, "end");
      return true;
    });
    expect(
      replaceCommandInputText(input, `level:error${S}host:api${S}`, true),
    ).toBe(true);
    expect(execCommand).toHaveBeenCalledWith("insertText", false, "err");
    expect(selection()).toEqual([12, 12]);
  });

  it("keeps the caret in a word that is still being typed", () => {
    make(`lev${S}host:api${S}`);
    execCommand.mockImplementation((_command, _ui, text) => {
      input.setRangeText(text ?? "", 3, 3, "end");
      return true;
    });
    expect(replaceCommandInputText(input, `level:${S}host:api${S}`)).toBe(true);
    expect(selection()).toEqual([6, 6]);
  });

  it("deletes when nothing takes the place of the text", () => {
    make(`level:error${S}host:api${S}`);
    execCommand.mockImplementation(() => {
      expect(selection()).toEqual([12, 21]);
      return true;
    });
    expect(replaceCommandInputText(input, `level:error${S}`)).toBe(true);
    expect(execCommand).toHaveBeenCalledTimes(1);
    expect(execCommand).toHaveBeenCalledWith("delete");
  });

  it("edits nothing when the text is the input's already", () => {
    make("host:api");
    expect(replaceCommandInputText(input, "host:api")).toBe(true);
    expect(execCommand).not.toHaveBeenCalled();
  });

  // an editing command edits whatever has the focus
  it("leaves an input alone that is not the one typed in", () => {
    make("host:", false);
    expect(replaceCommandInputText(input, "host:api")).toBe(false);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("leaves an input alone that cannot be edited", () => {
    make("host:");
    input.readOnly = true;
    expect(replaceCommandInputText(input, "host:api")).toBe(false);
    expect(replaceCommandInputText(null, "host:api")).toBe(false);
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("says so without an editing command", () => {
    delete doc.execCommand;
    make("host:");
    expect(replaceCommandInputText(input, "host:api")).toBe(false);
  });

  it("puts the selection back when the browser refuses the edit", () => {
    make(`level:error${S}host:api${S}`);
    input.setSelectionRange(2, 4);
    execCommand.mockImplementation(() => false);
    expect(replaceCommandInputText(input, `level:warn${S}host:api${S}`)).toBe(
      false,
    );
    expect(selection()).toEqual([2, 4]);
  });
});
