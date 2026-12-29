"use client";

import { TextShimmer } from "@dtf/registry/components/data-table/data-table-filter-command-ai/text-shimmer";
import { useAIFilters } from "@dtf/registry/components/data-table/data-table-filter-command-ai/use-ai-filters";
import {
  commandFilterHoverProps,
  commandTextClassName,
  DataTableFilterCommandHighlight,
  DataTableFilterCommandInput,
  getCommandCaretFromPoint,
  replaceCommandInputText,
} from "@dtf/registry/components/data-table/data-table-filter-command/filter-input";
import {
  columnFiltersParserFromSchema,
  getCommandInputSegments,
  getFieldOptions,
  getFilterValue,
  getWordByCaretPosition,
  hasCommandOperator,
  replaceInputByFieldType,
  slotCommandInput,
  splitCommandWordOperator,
  toPlainCommandInput,
} from "@dtf/registry/components/data-table/data-table-filter-command/utils";
import { useDataTable } from "@dtf/registry/components/data-table/data-table-provider";
import type { DataTableFilterField } from "@dtf/registry/components/data-table/types";
import { buttonVariants } from "@dtf/registry/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@dtf/registry/components/ui/command";
import { Kbd } from "@dtf/registry/components/ui/kbd";
import { Separator } from "@dtf/registry/components/ui/separator";
import { useHotKey } from "@dtf/registry/hooks/use-hot-key";
import { useLocalStorage } from "@dtf/registry/hooks/use-local-storage";
import { isStructuredQuery } from "@dtf/registry/lib/ai";
import { getCommandHistoryKey } from "@dtf/registry/lib/constants/local-storage";
import { formatCompactNumber } from "@dtf/registry/lib/format";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import { boxRadiusClassName } from "@dtf/registry/lib/style";
import type { TableSchemaDefinition } from "@dtf/registry/lib/table-schema";
import { cn } from "@dtf/registry/lib/utils";
import { formatDistanceToNow } from "date-fns";
import { LoaderCircle, Search, Sparkles, X } from "lucide-react";
import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "sonner";

interface DataTableFilterAICommandProps {
  /** BYOS schema definition for parsing/serializing filter values */
  schema: SchemaDefinition;
  /** Table schema definition for AI context generation */
  tableSchema: TableSchemaDefinition;
  /** API endpoint that streams AI filter results */
  api: string;
  /** Unique ID for this table (used to namespace localStorage) */
  tableId?: string;
}

/**
 * Box chrome — radius, border, background, focus ring — comes from the
 * project's own `buttonVariants` rather than from hardcoded utilities: every
 * shadcn style keeps its box rhythm in that string, so a `rounded-lg border`
 * that looks right on the default style is wrong on `nova`, which rounds and
 * pads its boxes with other tokens. The closed trigger and the open command
 * box share the constant, which is what keeps the two states identical.
 */
const boxClassName = cn(
  buttonVariants({ variant: "outline" }),
  "h-11 w-full justify-start gap-2 px-3 text-sm font-normal",
);

export function DataTableFilterAICommand({
  schema,
  tableSchema,
  api,
  tableId = "default",
}: DataTableFilterAICommandProps) {
  const {
    table,
    isLoading,
    filterFields: _filterFields,
    getFacetedUniqueValues,
  } = useDataTable();
  const columnFilters = table.state.columnFilters;
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState<boolean>(false);
  // where a click on the closed trigger was, as a position in its text
  const caretRef = useRef<number | null>(null);
  const [currentWord, setCurrentWord] = useState<string>("");
  const isSerializingRef = useRef(false);
  const filterFields = useMemo(
    () => _filterFields?.filter((i) => !i.commandDisabled),
    [_filterFields],
  );
  const columnParser = useMemo(
    () => columnFiltersParserFromSchema({ schema, filterFields }),
    [schema, filterFields],
  );
  const [inputValue, setInputValue] = useState<string>(
    columnParser.serialize(columnFilters),
  );
  // `level:!err` suggests for `level:err` and keeps the `!` on the pick
  const commandWord = useMemo(
    () => splitCommandWordOperator({ word: currentWord, schema }),
    [currentWord, schema],
  );
  const getSegments = useCallback(
    (input: string) =>
      getCommandInputSegments({ input, schema, filterFields, currentWord }),
    [schema, filterFields, currentWord],
  );
  const hasNot = useMemo(
    () => hasCommandOperator({ schema, filterFields, operator: "not" }),
    [schema, filterFields],
  );
  // A pick goes in as an edit of the input, so that the browser can undo it;
  // `word` is the word being typed once it is in.
  const pick = (next: string, word: string) => {
    const text = slotCommandInput(
      getCommandInputSegments({
        input: next,
        schema,
        filterFields,
        currentWord: word,
      }),
    );
    if (!replaceCommandInputText(inputRef.current, text, word === "")) {
      setInputValue(next);
    }
    // after the edit: it reports the word at its caret
    setCurrentWord(word);
  };
  const segments = useMemo(
    () => getSegments(inputValue),
    [getSegments, inputValue],
  );
  // The closed trigger's filters are the table's: removing one there resets
  // the column, and the text follows from the filters as it does on close.
  const removeFilter = (index: number) => {
    const segment = segments[index];
    if (segment?.type !== "filter") return;
    table.getColumn(segment.key.slice(0, -1))?.setFilterValue(undefined);
  };
  const [lastSearches, setLastSearches] = useLocalStorage<
    {
      search: string;
      timestamp: number;
    }[]
  >(getCommandHistoryKey(tableId), []);

  // Detect if the current input looks like natural language (for UI hints).
  // Single-word input that partially matches a field name → structured mode.
  // Multi-word input without key:value syntax → natural language mode.
  const isNaturalLanguage = useMemo(() => {
    const trimmed = inputValue.trim();
    if (!trimmed) return false;
    if (isStructuredQuery(trimmed, tableSchema)) return false;

    const words = trimmed.split(/\s+/);

    // Single word: only treat as natural language if it doesn't match any field
    if (words.length === 1) {
      const word = words[0]!.toLowerCase();
      const matchesField = filterFields.some((f) => {
        const key = String(f.value).toLowerCase();
        return key.startsWith(word) || key.includes(word);
      });
      if (matchesField) return false;
    }

    // Multiple words without key:value → natural language
    return (
      words.length > 1 ||
      !filterFields.some((f) => {
        const key = String(f.value).toLowerCase();
        return key === words[0]?.toLowerCase();
      })
    );
  }, [inputValue, tableSchema, filterFields]);

  // Track the last AI query for display while loading
  const [aiQuery, setAIQuery] = useState<string | null>(null);

  // The operators the filter schema reads: what the AI may answer with, when
  // the endpoint was created with them too.
  const aiOperators = useMemo(
    () => [
      ...new Set(
        Object.values(schema).flatMap(
          (fieldBuilder) => fieldBuilder._config.operators ?? [],
        ),
      ),
    ],
    [schema],
  );

  // AI filters hook
  const { infer, isLoading: isAILoading } = useAIFilters({
    api,
    tableSchema,
    operators: aiOperators,
    onField(key, value) {
      table.getColumn(key)?.setFilterValue(value);
    },
    onFinish(state) {
      // Final reconciliation: set all validated fields
      for (const [key, value] of Object.entries(state)) {
        table.getColumn(key)?.setFilterValue(value);
      }
      // Serialize from the validated state directly to avoid stale table state
      const syntheticFilters = Object.entries(state).map(([id, value]) => ({
        id,
        value,
      }));
      isSerializingRef.current = true;
      setInputValue(columnParser.serialize(syntheticFilters));
    },
    onComplete() {
      setAIQuery(null);
    },
    onStart() {
      // Clear existing filters before AI applies new ones (replace-all strategy)
      for (const field of filterFields) {
        if (typeof field.value === "string") {
          table.getColumn(field.value)?.setFilterValue(undefined);
        }
      }
    },
    onError(error) {
      setAIQuery(null);
      toast.error("Failed to infer filters", {
        description: error.message,
      });
    },
  });

  useEffect(() => {
    if (isSerializingRef.current) {
      isSerializingRef.current = false;
      return;
    }
    if (currentWord !== "" && open) return;
    if (currentWord !== "" && !open) setCurrentWord("");
    if (inputValue.trim() === "" && !open) return;

    const searchParams = columnParser.parse(inputValue);

    const currentFilters = table.state.columnFilters;
    const currentEnabledFilters = currentFilters.filter((filter) => {
      const field = _filterFields?.find((field) => field.value === filter.id);
      return !field?.commandDisabled;
    });
    for (const key of Object.keys(searchParams)) {
      const value = searchParams[key as keyof typeof searchParams];
      table.getColumn(key)?.setFilterValue(value);
    }
    const currentFiltersToReset = currentEnabledFilters.filter((filter) => {
      return !(filter.id in searchParams);
    });
    for (const filter of currentFiltersToReset) {
      table.getColumn(filter.id)?.setFilterValue(undefined);
    }

    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inputValue, open, currentWord]);

  useEffect(() => {
    if (!open) {
      isSerializingRef.current = true;
      setInputValue(columnParser.serialize(columnFilters));
    }
  }, [columnFilters, filterFields, open]);

  useHotKey(() => setOpen((open) => !open), "k");

  useEffect(() => {
    if (open) {
      const input = inputRef?.current;
      input?.focus();
      // Opened by a click on the trigger: the input holds the text the
      // trigger drew, so the position found there is the caret's.
      if (input && caretRef.current !== null) {
        const caret = Math.min(caretRef.current, input.value.length);
        input.setSelectionRange(caret, caret);
      }
      caretRef.current = null;
    }
  }, [open]);

  function handleClose() {
    setOpen(false);
    const search = inputValue.trim();
    if (!search) return;
    const timestamp = Date.now();
    const searchIndex = lastSearches.findIndex(
      (item) => item.search === search,
    );
    if (searchIndex !== -1) {
      setLastSearches(
        lastSearches.map((item, i) =>
          i === searchIndex ? { ...item, timestamp } : item,
        ),
      );
      return;
    }
    setLastSearches([...lastSearches, { search, timestamp }]);
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Escape") {
      inputRef?.current?.blur();
      return;
    }
    if (e.key === "Enter" && isNaturalLanguage) {
      // Let cmdk handle Enter if an item is selected (e.g., a suggestion)
      const selected = document.querySelector("[cmdk-item][data-selected]");
      if (selected) return;

      e.preventDefault();
      const query = inputValue.trim();
      const handled = infer(inputValue);
      if (handled) {
        setAIQuery(query);
        handleClose();
      }
    }
  }

  return (
    <div>
      {/* REMINDER: the closed trigger and the open command box draw the same
          `boxClassName`, so toggling the command can never change the box's
          height, radius or padding, and the dropdown borrows its radius from
          the same place. Keep the height on the boxes, not on their children —
          a taller child (kbd, spinner, browser extension node) must not
          grow one state only. */}
      {/* The closed trigger shows the same highlighted text as the open input,
          at the same place, so opening the command moves nothing. A click
          anywhere in the box opens it; the button is that action for the
          keyboard. */}
      <div
        data-slot="command-trigger"
        className={cn(
          boxClassName,
          "text-muted-foreground has-[:focus-visible]:border-ring has-[:focus-visible]:ring-ring/50 cursor-text has-[:focus-visible]:ring-[3px]",
          open ? "hidden" : "visible",
        )}
        onClick={(e) => {
          // The caret goes where the click was; past the text, to its end.
          // While a prompt is shown the trigger's text is not the input's.
          const caret = aiQuery
            ? null
            : getCommandCaretFromPoint(
                e.currentTarget.querySelector("button"),
                e.clientX,
                e.clientY,
              );
          caretRef.current = caret ?? Infinity;
          // the word the caret is put into is the one being edited: its
          // suggestions show, as they do once something is typed there
          if (caret !== null) {
            setCurrentWord(
              getWordByCaretPosition({
                value: inputValue,
                caretPosition: Math.min(caret, inputValue.length),
              }),
            );
          }
          setOpen(true);
        }}
        {...commandFilterHoverProps}
      >
        {isLoading || isAILoading ? (
          <LoaderCircle className="size-4 shrink-0 animate-spin opacity-50" />
        ) : (
          <Search className="size-4 shrink-0 opacity-50" />
        )}
        <button
          type="button"
          className={cn(
            commandTextClassName,
            "text-foreground -ml-[3px] h-full min-w-8 flex-1 cursor-text overflow-hidden pl-[3px] text-left whitespace-pre outline-hidden",
          )}
        >
          {aiQuery ? (
            <TextShimmer duration={2}>{aiQuery}</TextShimmer>
          ) : inputValue.trim() ? (
            <DataTableFilterCommandHighlight
              segments={segments}
              onRemove={removeFilter}
            />
          ) : (
            <span className="text-muted-foreground">Search data table...</span>
          )}
        </button>
        <Kbd className="text-muted-foreground">
          <span className="mr-1">⌘</span>
          <span>K</span>
        </Kbd>
      </div>
      <Command
        className={cn(
          // The root only lays the box and the dropdown out: every visible
          // edge below is drawn by them, so strip the surface a style may put
          // here (nova ships `bg-popover p-1`, whose padding inset the
          // dropdown by 4px and whose radius disagreed with the trigger). Its
          // size is left alone: styles use `size-full`, which `h-*`/`w-*` do
          // not replace in `cn`, and a full height resolves to auto here.
          "overflow-visible border-none bg-transparent p-0 shadow-none",
          open ? "visible" : "hidden",
        )}
        filter={(value, search, keywords) =>
          getFilterValue({
            value,
            // cmdk hands back the input's own text, slots included
            search: toPlainCommandInput(search),
            keywords,
            currentWord: commandWord.word,
          })
        }
      >
        <div
          className={cn(
            boxClassName,
            "focus-within:border-ring focus-within:ring-ring/50 focus-within:ring-[3px]",
          )}
        >
          <Search className="size-4 shrink-0 opacity-50" />
          <DataTableFilterCommandInput
            ref={inputRef}
            segments={segments}
            getSegments={getSegments}
            value={inputValue}
            onValueChange={setInputValue}
            onKeyDown={handleKeyDown}
            onBlur={handleClose}
            // The filters follow the text at once, whatever word the caret
            // is left next to: while a word is being typed they wait for it.
            onFilterRemove={() => setCurrentWord("")}
            onTextInput={({ value, caretPosition }) => {
              const word = getWordByCaretPosition({
                value,
                caretPosition: caretPosition || -1,
              });
              setCurrentWord(word);
            }}
            placeholder="Search data table..."
          />
        </div>
        <div className="relative">
          <div
            className={cn(
              "bg-popover text-popover-foreground animate-in absolute top-2 z-10 w-full overflow-hidden border shadow-md outline-hidden",
              boxRadiusClassName,
            )}
          >
            <CommandList className="max-h-[310px]">
              {!isNaturalLanguage && (
                <>
                  <CommandGroup heading="Filter">
                    {filterFields.map((field) => {
                      if (typeof field.value !== "string") return null;
                      if (inputValue.includes(`${field.value}:`)) return null;
                      return (
                        <CommandItem
                          key={field.value}
                          value={field.value}
                          onMouseDown={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                          }}
                          onSelect={(value) => {
                            const word = `${value}:`;
                            // lots of cheat
                            const isStarting = currentWord === inputValue;
                            const prefix = isStarting ? "" : " ";
                            pick(
                              currentWord.trim() === ""
                                ? `${inputValue}${word}`
                                : `${inputValue.replace(
                                    `${prefix}${currentWord}`,
                                    `${prefix}${value}`,
                                  )}:`,
                              word,
                            );
                          }}
                          className="group"
                        >
                          {field.value}
                          <CommandItemSuggestions field={field} />
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                  <CommandSeparator />
                  <CommandGroup heading="Query">
                    {filterFields?.map((field) => {
                      if (typeof field.value !== "string") return null;
                      if (!currentWord.includes(`${field.value}:`)) return null;

                      const column = table.getColumn(field.value);
                      const facetedValue =
                        getFacetedUniqueValues?.(table, field.value) ||
                        column?.getFacetedUniqueValues();

                      const options = getFieldOptions({ field, facetedValue });

                      return options.map((optionValue) => {
                        return (
                          <CommandItem
                            key={`${String(field.value)}:${optionValue}`}
                            value={`${String(field.value)}:${optionValue}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onSelect={(value) => {
                              pick(
                                replaceInputByFieldType({
                                  prev: inputValue,
                                  currentWord,
                                  optionValue,
                                  value,
                                  field,
                                  operatorPrefix: commandWord.prefix,
                                }),
                                "",
                              );
                            }}
                          >
                            {`${optionValue}`}
                            {/* data-slot="command-shortcut" hides the check icon the shadcn nova
                                presets append to every item - a second ml-auto child would
                                otherwise split the row and leave the count mid-way */}
                            {facetedValue?.has(optionValue) ? (
                              <span
                                data-slot="command-shortcut"
                                className="text-muted-foreground ml-auto font-mono"
                              >
                                {formatCompactNumber(
                                  facetedValue.get(optionValue) || 0,
                                )}
                              </span>
                            ) : null}
                          </CommandItem>
                        );
                      });
                    })}
                  </CommandGroup>
                  <CommandEmpty>No results found.</CommandEmpty>
                </>
              )}
              {isNaturalLanguage && inputValue.trim() && (
                <CommandGroup heading="Infer">
                  <CommandItem
                    value={`ai:${inputValue.trim()}`}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                    }}
                    onSelect={() => {
                      const query = inputValue.trim();
                      const handled = infer(inputValue);
                      if (handled) {
                        setAIQuery(query);
                        handleClose();
                      }
                    }}
                  >
                    <Sparkles className="size-4 shrink-0" />
                    {inputValue.trim()}
                    <span
                      data-slot="command-shortcut"
                      className="text-muted-foreground ml-auto text-xs"
                    >
                      describe your query to infer filters
                    </span>
                  </CommandItem>
                </CommandGroup>
              )}
              {lastSearches.length > 0 && (
                <>
                  <CommandSeparator />
                  <CommandGroup heading="Suggestions">
                    {lastSearches
                      .sort((a, b) => b.timestamp - a.timestamp)
                      .slice(0, 5)
                      .map((item) => {
                        return (
                          <CommandItem
                            key={`suggestion:${item.search}`}
                            value={`suggestion:${item.search}`}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                            }}
                            onSelect={(value) => {
                              const search = value.replace("suggestion:", "");
                              pick(`${search} `, "");
                            }}
                            className="group"
                          >
                            {item.search}
                            <span
                              data-slot="command-shortcut"
                              className="text-muted-foreground/80 ml-auto truncate group-aria-selected:block"
                            >
                              {formatDistanceToNow(item.timestamp, {
                                addSuffix: true,
                              })}
                            </span>
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                              }}
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setLastSearches(
                                  lastSearches.filter(
                                    (i) => i.search !== item.search,
                                  ),
                                );
                              }}
                              className={cn(
                                "hover:bg-background ml-1 hidden p-0.5 group-aria-selected:block",
                                boxRadiusClassName,
                              )}
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </CommandItem>
                        );
                      })}
                  </CommandGroup>
                </>
              )}
            </CommandList>
            <div
              className="bg-accent/50 text-accent-foreground flex flex-wrap justify-between gap-2 border-t px-2 py-1.5 text-sm"
              cmdk-footer=""
            >
              <div className="flex flex-wrap gap-2">
                <span>
                  Use <Kbd>↑</Kbd> <Kbd>↓</Kbd> to navigate
                </span>
                <span>
                  <Kbd>Enter</Kbd> to query
                </span>
                <span>
                  <Kbd>Esc</Kbd> to close
                </span>
                <Separator
                  orientation="vertical"
                  className="my-auto data-[orientation=vertical]:h-3"
                />
                <span>
                  Union: <Kbd>regions:a,b</Kbd>
                </span>
                <span>
                  Range: <Kbd>p95:59-340</Kbd>
                </span>
                <span>
                  Spaces: <Kbd>name:&quot;a b&quot;</Kbd>
                </span>
                {/* one operator, as a pointer that they exist: the footer
                    is a single line, the docs have the rest */}
                {hasNot ? (
                  <span>
                    Not: <Kbd>regions:!a</Kbd>
                  </span>
                ) : null}
                <Separator
                  orientation="vertical"
                  className="my-auto data-[orientation=vertical]:h-3"
                />
                <span>
                  AI:{" "}
                  <Kbd>
                    <Sparkles className="size-2.5 shrink-0" />
                  </Kbd>
                </span>
              </div>
              {lastSearches.length ? (
                <button
                  type="button"
                  className="text-muted-foreground hover:text-accent-foreground"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                  }}
                  onClick={() => setLastSearches([])}
                >
                  Clear suggestions
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </Command>
    </div>
  );
}

function CommandItemSuggestions<TData>({
  field,
}: {
  field: DataTableFilterField<TData>;
}) {
  const { table, getFacetedMinMaxValues, getFacetedUniqueValues } =
    useDataTable();
  const value = field.value as string;
  switch (field.type) {
    case "checkbox": {
      return (
        <span className="text-muted-foreground/80 ml-1 hidden truncate group-aria-selected:block">
          {getFacetedUniqueValues
            ? Array.from(getFacetedUniqueValues(table, value)?.keys() || [])
                .map((value) => `[${value}]`)
                .join(" ")
            : field.options?.map(({ value }) => `[${value}]`).join(" ")}
        </span>
      );
    }
    case "slider": {
      const [min, max] = getFacetedMinMaxValues?.(table, value) || [
        field.min,
        field.max,
      ];
      return (
        <span className="text-muted-foreground/80 ml-1 hidden truncate group-aria-selected:block">
          [{min} - {max}]
        </span>
      );
    }
    case "input": {
      return (
        <span className="text-muted-foreground/80 ml-1 hidden truncate group-aria-selected:block">
          [{`${String(field.value)}`} input]
        </span>
      );
    }
    default: {
      return null;
    }
  }
}
