"use client";

import { boxRadiusClassName } from "@dtf/registry/lib/style";
import { cn } from "@dtf/registry/lib/utils";
import { Command as CommandPrimitive } from "cmdk";
import { X } from "lucide-react";
import * as React from "react";
import {
  COMMAND_SLOT,
  getCommandFilterRange,
  slotCommandInput,
  toPlainCommandInput,
  type CommandInputSegment,
} from "./utils";

/**
 * A filter is drawn as a pill with a remove button, in one plain `<input>`.
 *
 * A pill needs room the text does not have, and the room has to exist in the
 * input's own text layout or the caret drifts off the glyphs. So the space
 * that ends a filter is held as an em space (`COMMAND_SLOT`), and this font
 * — one empty glyph, 2.2em wide, for that character only — goes first in the
 * font stack of the input and of everything drawn over it. Both lay the same
 * string out the same way; nothing is measured.
 *
 * Built with fontTools: `FontBuilder(1000)`, glyph order `[.notdef, slot]`,
 * cmap `{0x2003: "slot"}`, advance 2200, ascent 500 / descent -100 so it can
 * never grow a line box, saved as woff2 (304 bytes).
 */
const SLOT_FONT = "data-table-filter-slot";
const SLOT_FONT_FACE = `@font-face{font-family:${SLOT_FONT};src:url(data:font/woff2;base64,d09GMgABAAAAAAEwAAoAAAAAAoAAAADqAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAABmAANAocNgE2AiQDCAsGAAQgBWkHKxvfAWAuCmxj8phUIZozxcp6jRDS6UMIP5Z4/p/7fvvce/9vGnUYQdMskiIIMAwxslr+0p5uc3p5X/HX0xeBEsEgEEtInoBkeYhpzuHvcjo5PgBm2pbZKdVM0zCwtoAizG1s6hFc0anRC6/ozWtsDMoP8DKG277tLCtk4QAAbkGhcakFl8Ytxgi3va5a3D8BUGAQDDaAAWEO+qjeAQTh6u1X/1n9C/xMIueQz0ArEBYo7X7hWwgAoLK0GdTYAYq7xrOA2EdA2bGvZfbEpbOC5dhTIpM+4Vlo1A80F5WQBnpKF46PtqTsitQcNg==) format("woff2");unicode-range:U+2003}`;

// The input and the layer over it must set their text identically, or the
// pills drift off the glyphs: one constant, the slot font first, then the
// monospace `font-mono` would give. 16px on touch keeps iOS from zooming on
// focus.
//
// No ligatures: a font that has them (Geist Mono) draws `host:=a` with the
// key's colon and the operator as one glyph, in the key's muted colour, and
// `>=` as a sign nobody typed.
export const commandTextClassName =
  "[font-family:data-table-filter-slot,var(--font-mono,ui-monospace,monospace)] text-base tracking-normal [font-variant-ligatures:none] pointer-fine:text-sm";

// An alpha of the foreground rather than `bg-muted`: the box takes the muted
// colour itself on hover, which made the tint disappear.
const filterClassName = cn(
  "bg-foreground/6 data-hover:bg-foreground/10",
  boxRadiusClassName,
);

// The box a remove button is placed in: a box of its own, so the button moves
// with it. Placed against a bare inline span, the button's position depends
// on the browser laying it out again whenever the text before it changes.
const slotClassName = "relative inline-block";

/**
 * Marks the filter under the pointer (`data-hover`). Spread on a box that
 * contains the filters and takes the pointer.
 *
 * Not `:hover`: over the open input the filters are in a layer the pointer
 * goes through, and in the closed trigger the remove button lies on a filter
 * without being inside it. So the pointer is compared with each filter's box,
 * which its button is part of.
 */
export const commandFilterHoverProps = {
  onMouseMove(event: React.MouseEvent<HTMLElement>) {
    const { clientX: x, clientY: y } = event;
    for (const filter of event.currentTarget.querySelectorAll(
      '[data-slot="command-filter"]',
    )) {
      const box = filter.getBoundingClientRect();
      filter.toggleAttribute(
        "data-hover",
        x >= box.left && x <= box.right && y >= box.top && y <= box.bottom,
      );
    }
  },
  onMouseLeave(event: React.MouseEvent<HTMLElement>) {
    for (const filter of event.currentTarget.querySelectorAll("[data-hover]")) {
      filter.removeAttribute("data-hover");
    }
  },
};

type CaretFromPoint = {
  caretPositionFromPoint?: (
    x: number,
    y: number,
  ) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => Range | null;
};

/**
 * The character of the command's text that a point is on, as the caret
 * position it stands for in the input: the closed trigger draws the same
 * string at the same place, so a click on it can put the caret where the
 * pointer is once the command is open.
 *
 * `null` when the point is not on the text (the room after it, the icon, a
 * click made by the keyboard) or the browser cannot tell.
 */
export function getCommandCaretFromPoint(
  text: Element | null,
  x: number,
  y: number,
): number | null {
  if (!text) return null;
  const doc = text.ownerDocument as Document & CaretFromPoint;
  let node: Node | null = null;
  let offset = 0;
  if (doc.caretPositionFromPoint) {
    const position = doc.caretPositionFromPoint(x, y);
    node = position?.offsetNode ?? null;
    offset = position?.offset ?? 0;
  } else if (doc.caretRangeFromPoint) {
    const range = doc.caretRangeFromPoint(x, y);
    node = range?.startContainer ?? null;
    offset = range?.startOffset ?? 0;
  }
  if (!node || node.nodeType !== Node.TEXT_NODE || !text.contains(node)) {
    return null;
  }
  const walker = doc.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  let before = 0;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    if (current === node) return before + offset;
    // the font's `<style>`, where React leaves it in place
    if (current.parentElement?.tagName === "STYLE") continue;
    before += current.textContent?.length ?? 0;
  }
  return null;
}

/**
 * Whether the slot font is there. Without it (a content security policy that
 * blocks inline styles or `data:` fonts) a slot is as wide as the font draws
 * an em space, which is no room for a button: the filters are then tinted
 * and nothing more.
 */
function useSlotFont() {
  const [loaded, setLoaded] = React.useState(true);
  React.useEffect(() => {
    if (!document.fonts) return;
    let live = true;
    document.fonts.load(`1em ${SLOT_FONT}`, COMMAND_SLOT).then(
      (faces) => live && faces.length === 0 && setLoaded(false),
      () => live && setLoaded(false),
    );
    return () => {
      live = false;
    };
  }, []);
  return loaded;
}

/**
 * The command's text with every filter drawn as a pill and its key muted.
 * Drawn over the open input and, as is, in the closed trigger — the two
 * states show the same thing in the same place, so opening the command moves
 * nothing.
 *
 * `text` is the string the input holds right now, when that is not simply the
 * segments with their slots in place: a slot is drawn where the input has
 * one, never where it is about to.
 */
export function DataTableFilterCommandHighlight({
  segments,
  text = slotCommandInput(segments),
  onRemove,
  decorative,
}: {
  segments: CommandInputSegment[];
  text?: string;
  /** Remove the filter at `segments[index]`. Without it no button is drawn. */
  onRemove?: (index: number) => void;
  /**
   * The text repeats one that assistive technology already reads (the input
   * under it): only the remove buttons are exposed.
   */
  decorative?: boolean;
}) {
  const slotFont = useSlotFont();
  let at = 0;

  // A span, not a button: the closed trigger draws this inside its own
  // button. Tab reaches it, Enter and Space press it.
  const remove = (index: number) =>
    onRemove && slotFont ? (
      <span
        data-slot="command-filter-remove"
        role="button"
        tabIndex={0}
        aria-label={`Remove filter ${segments[index]?.text ?? ""}`}
        // a click keeps the focus, and with it the open command, where it is
        onMouseDown={(e) => e.preventDefault()}
        onClick={(e) => {
          e.stopPropagation();
          onRemove(index);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          // not the command's: Enter there picks a suggestion
          e.stopPropagation();
          e.preventDefault();
          const trigger = e.currentTarget.closest("button");
          onRemove(index);
          // the button is gone with its filter; in the open command the
          // removal itself puts the focus back into the input
          trigger?.focus();
        }}
        className={cn(
          "text-muted-foreground hover:bg-foreground/10 hover:text-foreground focus-visible:ring-ring/50 focus-visible:text-foreground pointer-events-auto absolute top-1/2 left-[0.2em] flex size-[1.2em] -translate-y-1/2 cursor-pointer items-center justify-center outline-none focus-visible:ring-[3px]",
          boxRadiusClassName,
        )}
      >
        <X aria-hidden className="size-[0.85em]" />
      </span>
    ) : null;
  const hidden = decorative || undefined;

  return (
    <span>
      {/* React hoists and dedupes this by `href`, on the server as well */}
      <style href={SLOT_FONT} precedence="low">
        {SLOT_FONT_FACE}
      </style>
      {segments.map((segment, i) => {
        const chunk = text.slice(at, at + segment.text.length);
        at += segment.text.length;
        if (segment.type === "text") {
          if (chunk[0] !== COMMAND_SLOT || segments[i - 1]?.type !== "filter") {
            return decorative ? (
              <span key={i} aria-hidden>
                {chunk}
              </span>
            ) : (
              chunk
            );
          }
          return (
            <React.Fragment key={i}>
              <span data-slot="command-filter-slot" className={slotClassName}>
                {COMMAND_SLOT}
                {remove(i - 1)}
              </span>
              <span aria-hidden={hidden}>{chunk.slice(1)}</span>
            </React.Fragment>
          );
        }
        const last = i === segments.length - 1;
        // the pill reaches into the room that follows it: a slot, or at the
        // very end the input's own padding
        const slotted = slotFont && (last || text[at] === COMMAND_SLOT);
        return (
          <React.Fragment key={i}>
            <span
              data-slot="command-filter"
              aria-hidden={hidden}
              data-invalid={segment.invalid || undefined}
              data-slotted={slotted || undefined}
              // padding instead of a gap between filters: an inline span's
              // horizontal padding would move the text off the input's
              className={cn(
                filterClassName,
                "decoration-destructive -ml-[3px] py-[3px] pl-[3px] data-invalid:underline data-invalid:decoration-wavy data-invalid:underline-offset-4 data-slotted:-mr-[1.55em] data-slotted:pr-[1.55em]",
              )}
            >
              <span className="text-muted-foreground">{segment.key}</span>
              {chunk.slice(segment.key.length)}
            </span>
            {last && slotted ? (
              // the same box as a slot in the text, so the button does not
              // move when a space is typed after the filter
              <span data-slot="command-filter-slot" className={slotClassName}>
                {COMMAND_SLOT}
                {remove(i)}
              </span>
            ) : null}
          </React.Fragment>
        );
      })}
    </span>
  );
}

/**
 * Replaces the text of the command's input as one edit the browser can undo,
 * for text that comes from outside the input while it is being typed in (a
 * suggestion picked). `text` is what the input is to hold, slots included.
 *
 * Returns false when it could not: the input is not the one being typed in,
 * or the browser has no editing command. The text then has to go in through
 * `value`, which rewrites the input past its undo history.
 *
 * Regression: picks used to go in through `value` only, so nothing typed
 * before a pick, nor the pick itself, could be undone.
 */
export function replaceCommandInputText(
  input: HTMLInputElement | null | undefined,
  text: string,
  /** The edit ends a word: the caret goes past the space that follows it. */
  finished = false,
): boolean {
  if (!input || input.readOnly || input.disabled) return false;
  // an editing command edits whatever has the focus
  if (document.activeElement !== input) return false;
  if (typeof document.execCommand !== "function") return false;
  const from = input.value;
  if (from === text) return true;
  // only what differs is replaced, so that undo selects no more than that
  let start = 0;
  const shortest = Math.min(from.length, text.length);
  while (start < shortest && from[start] === text[start]) start++;
  let end = from.length;
  let textEnd = text.length;
  while (
    end > start &&
    textEnd > start &&
    from[end - 1] === text[textEnd - 1]
  ) {
    end--;
    textEnd--;
  }
  const { selectionStart, selectionEnd, selectionDirection } = input;
  input.setSelectionRange(start, end);
  const insert = text.slice(start, textEnd);
  // an empty insertion may be refused
  const done = insert
    ? document.execCommand("insertText", false, insert)
    : document.execCommand("delete");
  if (!done) {
    input.setSelectionRange(
      selectionStart,
      selectionEnd,
      selectionDirection ?? undefined,
    );
    return false;
  }
  // The caret goes to the end of the word the edit is in, not to the end of
  // what was put in. Regression: only what differs is put in, so a pick that
  // ends like the text it replaces (`or` to `error`) left the caret in the
  // middle of the word (`err|or`).
  const isSpace = (char: string | undefined) =>
    char === COMMAND_SLOT || char === " ";
  let caret = start + insert.length;
  while (caret < input.value.length && !isSpace(input.value[caret])) caret++;
  // Regression: a finished word in front of a space that was there already
  // left the caret before that space, and what was typed next joined the
  // pick (`level:errorhost:`). The caret goes past it, as it does past a
  // space the pick brings along.
  if (finished && insert && isSpace(input.value[caret])) caret++;
  if (input.selectionStart !== caret || input.selectionEnd !== caret) {
    input.setSelectionRange(caret, caret);
  }
  return true;
}

type DataTableFilterCommandInputProps = Omit<
  React.ComponentProps<typeof CommandPrimitive.Input>,
  "className" | "value" | "onValueChange" | "onInput" | "onBlur"
> & {
  /** The focus left the input and its remove buttons. */
  onBlur?: () => void;
  /** The command's text, with plain spaces. */
  value: string;
  onValueChange: (value: string) => void;
  /** The segments of `value`. */
  segments: CommandInputSegment[];
  /** The segments of any other text, to tell which of its spaces end a filter. */
  getSegments: (input: string) => CommandInputSegment[];
  /** The text and the caret after something was typed, pasted or cut. */
  onTextInput?: (state: { value: string; caretPosition: number }) => void;
  /**
   * A filter was removed by its button. Reported instead of `onTextInput`:
   * the caret is then next to whatever followed the filter, which nobody is
   * typing.
   */
  onFilterRemove?: () => void;
};

/**
 * The command's text input, with every `key:value` drawn as a pill while
 * typing.
 *
 * It stays one plain input — caret, selection, undo, copy and paste are the
 * browser's, and a click lands on the character under it. The pills come from
 * a layer over it that repeats the text; the input draws its own text
 * transparent and keeps the caret and the selection. Only the remove buttons
 * of that layer take the pointer; Tab moves to them from the input, and the
 * input counts as left (`onBlur`) once the focus is on neither.
 *
 * The input holds the text with slots (see `COMMAND_SLOT`); everything that
 * leaves this component — `onValueChange`, `onTextInput`, the clipboard — has
 * plain spaces.
 */
export function DataTableFilterCommandInput({
  segments,
  getSegments,
  value,
  onValueChange,
  onTextInput,
  onFilterRemove,
  ref,
  onScroll,
  onSelect,
  onCopy,
  onCut,
  onBlur,
  ...props
}: DataTableFilterCommandInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const trackRef = React.useRef<HTMLSpanElement>(null);
  React.useImperativeHandle(ref, () => inputRef.current!, []);

  // What the input holds. It has to be handed back to the input exactly: a
  // controlled input whose prop differs from its text gets rewritten by
  // React, past the browser's undo history and with the caret thrown to the
  // end. So the slots are only recomputed when the text was changed from
  // outside (a suggestion picked, the filters serialized on close).
  //
  // "From outside" is a `value` other than the one the held text was made
  // for. Regression: it used to be the held text read back as plain, which
  // never equals a value that has an em space of its own (`host:"a b"`
  // from the sidebar), so the text was set again on every render.
  const [held, setHeld] = React.useState(() => ({
    text: slotCommandInput(segments),
    value,
  }));
  let display = held.text;
  if (held.value !== value) {
    display = slotCommandInput(segments);
    setHeld({ text: display, value });
  }

  // an edit of ours is under way: the selection is not the user's until it
  // is done
  const editing = React.useRef(false);
  // a filter's button is removing it: reported by `onFilterRemove`
  const removing = React.useRef(false);
  const latest = React.useRef({ getSegments, onTextInput });
  React.useLayoutEffect(() => {
    latest.current = { getSegments, onTextInput };
  });

  const syncScroll = () => {
    if (trackRef.current && inputRef.current) {
      trackRef.current.style.transform = `translateX(${-inputRef.current.scrollLeft}px)`;
    }
  };
  // typing past the edge scrolls the input before any scroll event reaches us
  React.useLayoutEffect(syncScroll);

  // Keeps the input's slots where the filters end, through the browser's own
  // editing commands so that undo and redo keep working.
  React.useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    let composing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const slotted = (text: string) =>
      slotCommandInput(latest.current.getSegments(toPlainCommandInput(text)));
    // jsdom has no `execCommand`; a browser may refuse one
    const exec = (command: string, text?: string) =>
      typeof document.execCommand === "function" &&
      document.execCommand(command, false, text);
    const emit = () =>
      latest.current.onTextInput?.({
        value: toPlainCommandInput(input.value),
        caretPosition: input.selectionStart ?? input.value.length,
      });

    // Never inside the input event of the edit itself: WebKit corrupts its
    // redo history when a second edit lands in the middle of a typing command.
    const settle = (inputType?: string) => {
      if (timer || composing || input.value === slotted(input.value)) return;
      timer = setTimeout(() => {
        timer = undefined;
        // `execCommand` edits whatever has the focus: once that is another
        // field, the slot would be written into it
        if (
          composing ||
          document.activeElement !== input ||
          input.value === slotted(input.value)
        ) {
          return;
        }
        // undo and redo step over the state between an edit and its slots
        if (inputType === "historyUndo" || inputType === "historyRedo") {
          const before = input.value;
          editing.current = true;
          exec(inputType === "historyUndo" ? "undo" : "redo");
          editing.current = false;
          if (input.value !== before) {
            emit();
            settle(inputType);
          }
          return;
        }
        const from = input.value;
        const to = slotted(from);
        let start = 0;
        let end = from.length;
        while (from[start] === to[start]) start++;
        while (from[end - 1] === to[end - 1]) end--;
        const { selectionStart, selectionEnd, selectionDirection } = input;
        editing.current = true;
        input.setSelectionRange(start, end);
        const done = exec("insertText", to.slice(start, end));
        input.setSelectionRange(
          selectionStart,
          selectionEnd,
          selectionDirection ?? undefined,
        );
        editing.current = false;
        if (done) emit();
      }, 0);
    };

    // The common case in one step of the undo history: a typed space that
    // ends a filter goes in as a slot.
    const onBeforeInput = (event: InputEvent) => {
      if (editing.current || event.isComposing) return;
      if (event.inputType !== "insertText" || event.data !== " ") return;
      const { value: text, selectionStart, selectionEnd } = input;
      if (selectionStart === null || selectionEnd === null) return;
      const head = text.slice(0, selectionStart);
      const tail = text.slice(selectionEnd);
      if (slotted(`${head} ${tail}`) !== `${head}${COMMAND_SLOT}${tail}`) {
        return;
      }
      editing.current = true;
      if (exec("insertText", COMMAND_SLOT)) event.preventDefault();
      editing.current = false;
      emit();
    };
    // Pasted text goes in with its slots already in place, as one step of the
    // undo history. Whatever the paste changes around itself is left to
    // `settle`.
    const onPaste = (event: ClipboardEvent) => {
      const { value: text, selectionStart, selectionEnd } = input;
      if (selectionStart === null || selectionEnd === null) return;
      // a single-line input takes line breaks as spaces
      const pasted = event.clipboardData
        ?.getData("text/plain")
        .replace(/[\r\n]+/g, " ");
      if (!pasted) return;
      const head = text.slice(0, selectionStart);
      const tail = text.slice(selectionEnd);
      const insert = slotted(`${head}${pasted}${tail}`).slice(
        head.length,
        head.length + pasted.length,
      );
      editing.current = true;
      const done = exec("insertText", insert);
      editing.current = false;
      if (!done) return;
      event.preventDefault();
      emit();
      settle();
    };
    // No state is set from here: this runs before React's own handler, and a
    // render in between would put the old text back into the input.
    const onInput = (event: Event) => {
      if (!editing.current) settle((event as InputEvent).inputType);
    };
    const onCompositionStart = () => {
      composing = true;
    };
    const onCompositionEnd = () => {
      composing = false;
      settle();
    };

    input.addEventListener("beforeinput", onBeforeInput);
    input.addEventListener("input", onInput);
    input.addEventListener("paste", onPaste);
    input.addEventListener("compositionstart", onCompositionStart);
    input.addEventListener("compositionend", onCompositionEnd);
    return () => {
      clearTimeout(timer);
      input.removeEventListener("beforeinput", onBeforeInput);
      input.removeEventListener("input", onInput);
      input.removeEventListener("paste", onPaste);
      input.removeEventListener("compositionstart", onCompositionStart);
      input.removeEventListener("compositionend", onCompositionEnd);
    };
  }, []);

  /**
   * Removes a range as one edit the browser can undo. `filter` says the range
   * is a filter removed by its button.
   */
  const removeRange = (start: number, end: number, filter = false) => {
    const input = inputRef.current;
    // an input that cannot be edited keeps its text, cut and buttons included
    if (!input || input.readOnly || input.disabled) return;
    input.focus();
    input.setSelectionRange(start, end);
    removing.current = filter;
    if (
      typeof document.execCommand !== "function" ||
      !document.execCommand("delete")
    ) {
      // no input event follows this one: say what a deletion would have
      const next = value.slice(0, start) + value.slice(end);
      onValueChange(next);
      if (!filter) onTextInput?.({ value: next, caretPosition: start });
    }
    removing.current = false;
    if (filter) onFilterRemove?.();
  };

  // the clipboard gets plain spaces
  const copy = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const { selectionStart, selectionEnd } = event.currentTarget;
    if (selectionStart === null || selectionEnd === null) return false;
    if (selectionStart === selectionEnd) return false;
    event.clipboardData.setData(
      "text/plain",
      value.slice(selectionStart, selectionEnd),
    );
    event.preventDefault();
    return true;
  };

  return (
    <div
      className="relative h-full min-w-0 flex-1"
      // Tab moves from the input to the remove buttons: that is not leaving
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) onBlur?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && e.target !== inputRef.current) {
          inputRef.current?.focus();
        }
      }}
      {...commandFilterHoverProps}
    >
      <CommandPrimitive.Input
        ref={inputRef}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        aria-invalid={segments.some((s) => s.type === "filter" && s.invalid)}
        value={display}
        onValueChange={(text) => {
          const plain = toPlainCommandInput(text);
          setHeld({ text, value: plain });
          onValueChange(plain);
          if (editing.current || removing.current) return;
          onTextInput?.({
            value: plain,
            caretPosition: inputRef.current?.selectionStart ?? plain.length,
          });
        }}
        onScroll={(e) => {
          syncScroll();
          onScroll?.(e);
        }}
        onSelect={(e) => {
          syncScroll();
          onSelect?.(e);
        }}
        onCopy={(e) => {
          onCopy?.(e);
          if (!e.defaultPrevented) copy(e);
        }}
        onCut={(e) => {
          onCut?.(e);
          if (e.defaultPrevented) return;
          const { selectionStart, selectionEnd } = e.currentTarget;
          if (copy(e)) removeRange(selectionStart!, selectionEnd!);
        }}
        className={cn(
          commandTextClassName,
          // the room on the right is where the last filter's button goes
          "caret-foreground placeholder:text-muted-foreground relative flex h-full w-full bg-transparent pr-[2.2em] text-transparent outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        )}
        {...props}
      />
      <div
        data-slot="command-input-highlight"
        // A focused button scrolls this box to show itself, away from the
        // input's text. The input is what scrolls: bring the button into its
        // view instead.
        onFocus={(e) => {
          const input = inputRef.current;
          const track = trackRef.current;
          e.currentTarget.scrollLeft = 0;
          if (!input || !track) return;
          const box = e.target.getBoundingClientRect();
          const left = box.left - track.getBoundingClientRect().left;
          if (left < input.scrollLeft) {
            input.scrollLeft = left;
          } else if (left + box.width > input.scrollLeft + input.clientWidth) {
            input.scrollLeft = left + box.width - input.clientWidth;
          }
          syncScroll();
        }}
        className={cn(
          commandTextClassName,
          "text-foreground pointer-events-none absolute -inset-x-[3px] inset-y-0 flex items-center overflow-hidden px-[3px] whitespace-pre",
        )}
      >
        <span ref={trackRef} className="shrink-0">
          <DataTableFilterCommandHighlight
            segments={segments}
            text={display}
            decorative
            // no button on an input that cannot be edited
            onRemove={
              props.readOnly || props.disabled
                ? undefined
                : (index) =>
                    removeRange(...getCommandFilterRange(segments, index), true)
            }
          />
        </span>
      </div>
    </div>
  );
}
