/**
 * Field Builders for Schema Definition
 *
 * Provides a fluent API for defining filter field types with serialization.
 */

import {
  ARRAY_DELIMITER,
  parseOperatorText,
  serializeOperatorText,
  SLIDER_DELIMITER,
  SORT_DELIMITER,
  type FilterOperator,
  type OperatorValue,
} from "@dtf/registry/lib/delimiters";
import type { FieldBuilder, FieldConfig } from "./types";

// Helper to create a field builder from config
function createFieldBuilder<T>(config: FieldConfig<T>): FieldBuilder<T> {
  const builder: FieldBuilder<T> = {
    default(value: T) {
      return createFieldBuilder({ ...config, defaultValue: value });
    },

    delimiter(separator: string) {
      // Update serialize/parse functions when delimiter changes for arrays
      if (config.type === "array" && config.itemConfig) {
        const itemConfig = config.itemConfig as FieldConfig<unknown>;
        // the serialize/parse built below know nothing about operators, so a
        // field that has them is wrapped again
        const rebuild = (next: FieldConfig<T>): FieldBuilder<T> =>
          config.operators
            ? (withOperators(
                createFieldBuilder({ ...next, operators: undefined }),
                config.operators,
              ) as FieldBuilder<T>)
            : createFieldBuilder(next);
        return rebuild({
          ...config,
          delimiter: separator,
          serialize: (value: T) => {
            if (!Array.isArray(value)) return "";
            return value
              .map((item) => itemConfig.serialize(item))
              .join(separator);
          },
          parse: (str: string) => {
            if (!str) return config.defaultValue;
            const items = str.split(separator);
            const parsed = items
              .map((item) => itemConfig.parse(item))
              .filter(
                (item): item is NonNullable<typeof item> => item !== null,
              );
            return parsed as T;
          },
        });
      }
      return createFieldBuilder({ ...config, delimiter: separator });
    },

    serialize(fn: (value: T) => string) {
      return createFieldBuilder({ ...config, serialize: fn });
    },

    parse(fn: (value: string) => T | null) {
      return createFieldBuilder({ ...config, parse: fn });
    },

    get _config() {
      return config;
    },
  };

  return builder;
}

// String field
function string(): FieldBuilder<string | null> {
  return createFieldBuilder<string | null>({
    type: "string",
    defaultValue: null,
    delimiter: "",
    serialize: (value) => (value === null ? "" : String(value)),
    parse: (str) => (str === "" ? null : str),
  });
}

// Number field (integer)
function number(): FieldBuilder<number | null> {
  return createFieldBuilder<number | null>({
    type: "number",
    defaultValue: null,
    delimiter: "",
    serialize: (value) => (value === null ? "" : String(value)),
    parse: (str) => {
      if (str === "") return null;
      const num = parseInt(str, 10);
      return isNaN(num) ? null : num;
    },
  });
}

// Boolean field
function boolean(): FieldBuilder<boolean | null> {
  return createFieldBuilder<boolean | null>({
    type: "boolean",
    defaultValue: null,
    delimiter: "",
    serialize: (value) => (value === null ? "" : String(value)),
    parse: (str) => {
      if (str === "") return null;
      if (str === "true") return true;
      if (str === "false") return false;
      return null;
    },
  });
}

// Timestamp field (Date)
function timestamp(): FieldBuilder<Date | null> {
  return createFieldBuilder<Date | null>({
    type: "timestamp",
    defaultValue: null,
    delimiter: "",
    serialize: (value) => (value === null ? "" : String(value.getTime())),
    parse: (str) => {
      if (str === "") return null;
      const time = parseInt(str, 10);
      if (isNaN(time)) return null;
      const date = new Date(time);
      return isNaN(date.getTime()) ? null : date;
    },
  });
}

// String literal field (enum-like)
function stringLiteral<T extends readonly string[]>(
  literals: T,
): FieldBuilder<T[number] | null> {
  return createFieldBuilder<T[number] | null>({
    type: "stringLiteral",
    defaultValue: null,
    delimiter: "",
    literals,
    serialize: (value) => (value === null ? "" : String(value)),
    parse: (str) => {
      if (str === "") return null;
      return literals.includes(str as T[number]) ? (str as T[number]) : null;
    },
  });
}

// Array field
function array<T>(itemBuilder: FieldBuilder<T>): FieldBuilder<T[]> {
  const itemConfig = itemBuilder._config;
  const defaultDelimiter =
    itemConfig.type === "number" ? SLIDER_DELIMITER : ARRAY_DELIMITER;

  return createFieldBuilder<T[]>({
    type: "array",
    defaultValue: [],
    delimiter: defaultDelimiter,
    itemConfig: itemConfig as FieldConfig<unknown>,
    serialize: (value) => {
      if (!Array.isArray(value) || value.length === 0) return "";
      return value
        .map((item) => itemConfig.serialize(item))
        .join(defaultDelimiter);
    },
    parse: (str) => {
      if (!str) return [];
      const items = str.split(defaultDelimiter);
      const parsed = items
        .map((item) => itemConfig.parse(item))
        .filter((item): item is T => item !== null);
      return parsed;
    },
  });
}

/** `{ id: "timing.dns", desc: true }` → `"timing.dns.desc"`. */
export function serializeSortValue(value: {
  id: string;
  desc: boolean;
}): string {
  return `${value.id}${SORT_DELIMITER}${value.desc ? "desc" : "asc"}`;
}

/**
 * `"timing.dns.desc"` → `{ id: "timing.dns", desc: true }`.
 *
 * The direction is read after the *last* delimiter: column keys may contain
 * the delimiter themselves (the `"timing.dns"` nested-key convention), so
 * splitting at the first one turned `timing.dns.desc` into column `timing`,
 * ascending. A value with no `asc`/`desc` suffix is taken whole as the column
 * key, ascending — which keeps a bare `?sort=date` working and does not cut a
 * dotted key in two.
 */
export function parseSortValue(
  str: string,
): { id: string; desc: boolean } | null {
  if (!str) return null;
  const index = str.lastIndexOf(SORT_DELIMITER);
  const suffix = index === -1 ? "" : str.slice(index + SORT_DELIMITER.length);
  const hasDirection = suffix === "asc" || suffix === "desc";
  const id = hasDirection ? str.slice(0, index) : str;
  if (!id) return null;
  return { id, desc: suffix === "desc" };
}

/** One column of a sort: the shape of a TanStack `ColumnSort`. */
export type SortValue = { id: string; desc: boolean };

function isSortValue(value: unknown): value is SortValue {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { id?: unknown }).id === "string" &&
    (value as { id: string }).id !== "" &&
    typeof (value as { desc?: unknown }).desc === "boolean"
  );
}

/**
 * Whatever a `sort` state may hold, as a list: the single `field.sort()`
 * value, the `field.multiSort()` list, or nothing. For a handler that orders
 * by every sort it is given and is called with either field.
 *
 * Entries that are not a sort are dropped, and a column named twice keeps its
 * first place only.
 */
export function toSortList(value: unknown): SortValue[] {
  const items = Array.isArray(value) ? value : [value];
  const seen = new Set<string>();
  const list: SortValue[] = [];
  for (const item of items) {
    if (!isSortValue(item) || seen.has(item.id)) continue;
    seen.add(item.id);
    list.push({ id: item.id, desc: item.desc });
  }
  return list;
}

/**
 * `[{ id: "latency", desc: true }, { id: "date", desc: false }]` →
 * `"latency.desc,date.asc"`. The first entry is the primary sort.
 *
 * A list of one is written exactly as {@link serializeSortValue} writes it,
 * so a single sort is the same text with either field.
 *
 * A column key that contains the list delimiter cannot be told apart from two
 * entries, so such an entry is left out rather than written as something that
 * reads back as two other columns.
 */
export function serializeSortList(value: readonly SortValue[]): string {
  return toSortList(value)
    .filter((sort) => !sort.id.includes(ARRAY_DELIMITER))
    .map(serializeSortValue)
    .join(ARRAY_DELIMITER);
}

/**
 * `"latency.desc,date.asc"` → the list. Each entry is read by
 * {@link parseSortValue}; empty entries are skipped and a column named twice
 * keeps its first place. `null` when nothing is left, like every other parse.
 */
export function parseSortList(str: string): SortValue[] | null {
  if (!str) return null;
  const list = toSortList(str.split(ARRAY_DELIMITER).map(parseSortValue));
  return list.length > 0 ? list : null;
}

// Sort field { id: string, desc: boolean }
function sort(): FieldBuilder<{ id: string; desc: boolean } | null> {
  return createFieldBuilder<{ id: string; desc: boolean } | null>({
    type: "sort",
    defaultValue: null,
    delimiter: SORT_DELIMITER,
    serialize: (value) => (value === null ? "" : serializeSortValue(value)),
    parse: parseSortValue,
  });
}

/**
 * A sort on several columns (spec 0.1.0): `?sort=latency.desc,date.asc`, the
 * first entry being the primary sort. The value is always a list, empty when
 * there is no sort.
 *
 * Opt-in, next to `field.sort()` and not in place of it: a list endpoint that
 * predates multi-column sort reads `latency.desc,date.asc` as one unknown
 * column and does not sort at all. Use it only against an endpoint that
 * orders by every entry (`capabilities.multiSort` in its manifest). With this
 * field the table writes every sorted column to the store; with `field.sort()`
 * it writes the first one, as it always did.
 *
 * Sortable column keys may not contain `,` here (see
 * {@link serializeSortList}).
 */
function multiSort(): FieldBuilder<SortValue[]> {
  return createFieldBuilder<SortValue[]>({
    type: "multiSort",
    defaultValue: [],
    delimiter: ARRAY_DELIMITER,
    serialize: (value) => serializeSortList(value ?? []),
    parse: parseSortList,
  });
}

/**
 * Let a field carry a filter operator: `!error,warn`, `>=500`, `=exact`.
 *
 * The field's value becomes `T | { operator, value: T }`. A value without a
 * prefix parses exactly as the field alone would parse it, with one addition:
 * a leading `~` marks the rest as literal, and is written back whenever a
 * plain value would otherwise start like an operator (`~!foo`).
 *
 * A prefix that is not in `operators` parses to `null` rather than to the
 * literal text. Apply it last: `.parse()` and `.serialize()` replace the
 * wrapped functions.
 */
function withOperators<T>(
  builder: FieldBuilder<T>,
  operators: readonly FilterOperator[],
): FieldBuilder<T | OperatorValue<NonNullable<T>>> {
  const base = builder._config;
  if (operators.length === 0) {
    return builder as FieldBuilder<T | OperatorValue<NonNullable<T>>>;
  }
  return createFieldBuilder<T | OperatorValue<NonNullable<T>>>({
    ...(base as FieldConfig<unknown>),
    defaultValue: base.defaultValue,
    operators,
    serialize: (value) => serializeOperatorText(value, base.serialize),
    parse: (str) =>
      parseOperatorText(str, operators, base.parse, base.itemConfig?.parse) as
        | T
        | OperatorValue<NonNullable<T>>
        | null,
  });
}

// Export field builders
export const field = {
  string,
  number,
  boolean,
  timestamp,
  stringLiteral,
  array,
  sort,
  multiSort,
  withOperators,
};
