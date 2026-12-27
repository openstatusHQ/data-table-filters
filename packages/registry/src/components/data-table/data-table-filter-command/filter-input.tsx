"use client";

import { boxRadiusClassName } from "@dtf/registry/lib/style";
import { cn } from "@dtf/registry/lib/utils";
import { Command as CommandPrimitive } from "cmdk";
import * as React from "react";
import type { CommandInputSegment } from "./utils";

// The input and the layer behind it must set their text identically, or the
// highlight drifts off the glyphs: one constant, monospace so every character
// advances by the same width. 16px on touch keeps iOS from zooming on focus.
export const commandTextClassName =
  "font-mono text-base tracking-normal pointer-fine:text-sm";

// An alpha of the foreground rather than `bg-muted`: the box takes the muted
// colour itself on hover, which made the tint disappear.
const filterClassName = cn("bg-foreground/6", boxRadiusClassName);

/**
 * The command's text with every filter tinted and its key muted. Drawn behind
 * the open input and, as is, in the closed trigger — the two states show the
 * same thing in the same place, so opening the command moves nothing.
 */
export function DataTableFilterCommandHighlight({
  segments,
}: {
  segments: CommandInputSegment[];
}) {
  return (
    <span>
      {segments.map((segment, i) =>
        segment.type === "text" ? (
          segment.text
        ) : (
          <span
            key={i}
            data-invalid={segment.invalid || undefined}
            // padding instead of a gap between filters: an inline span's
            // horizontal padding would move the text off the input's
            className={cn(
              filterClassName,
              "decoration-destructive -mx-[3px] px-[3px] py-[3px] data-invalid:underline data-invalid:decoration-wavy data-invalid:underline-offset-4",
            )}
          >
            <span className="text-muted-foreground">{segment.key}</span>
            {segment.text.slice(segment.key.length)}
          </span>
        ),
      )}
    </span>
  );
}

type DataTableFilterCommandInputProps = Omit<
  React.ComponentProps<typeof CommandPrimitive.Input>,
  "className"
> & {
  segments: CommandInputSegment[];
};

/**
 * The command's text input, with every `key:value` highlighted while typing.
 *
 * It stays one plain input — caret, selection, undo, copy and paste are the
 * browser's. The colours come from a layer behind it that repeats the text;
 * the input draws its own text transparent and keeps only the caret.
 */
export function DataTableFilterCommandInput({
  segments,
  ref,
  onScroll,
  ...props
}: DataTableFilterCommandInputProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const mirrorRef = React.useRef<HTMLDivElement>(null);
  React.useImperativeHandle(ref, () => inputRef.current!, []);

  const syncScroll = () => {
    if (mirrorRef.current && inputRef.current) {
      mirrorRef.current.scrollLeft = inputRef.current.scrollLeft;
    }
  };
  // typing past the edge scrolls the input before any scroll event reaches us
  React.useLayoutEffect(syncScroll);

  return (
    <div className="relative h-full min-w-0 flex-1">
      <div
        ref={mirrorRef}
        aria-hidden
        data-slot="command-input-highlight"
        className={cn(
          commandTextClassName,
          "text-foreground pointer-events-none absolute -inset-x-[3px] inset-y-0 flex items-center overflow-hidden px-[3px] whitespace-pre",
        )}
      >
        <DataTableFilterCommandHighlight segments={segments} />
      </div>
      <CommandPrimitive.Input
        ref={inputRef}
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="off"
        aria-invalid={segments.some((s) => s.type === "filter" && s.invalid)}
        onScroll={(e) => {
          syncScroll();
          onScroll?.(e);
        }}
        className={cn(
          commandTextClassName,
          "caret-foreground placeholder:text-muted-foreground relative flex h-full w-full bg-transparent text-transparent outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        )}
        {...props}
      />
    </div>
  );
}
