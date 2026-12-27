export const ARRAY_DELIMITER = ",";
export const SLIDER_DELIMITER = "-";
export const SPACE_DELIMITER = "_";
// NOTE: intentionally the same character as SLIDER_DELIMITER. Sliders and
// timeranges both serialize as `min-max`, and the parser picks the branch from
// the column's filter type, not the delimiter. Keep these two in sync — changing
// one without the other silently breaks whichever filter kept the old value.
export const RANGE_DELIMITER = "-";
export const SORT_DELIMITER = ".";

// ── Filter operators ────────────────────────────────────────────────────────
// Spec 0.1.0. An operator is a prefix on the value, the same in the command
// text and in the URL: `level:!error,warn` and `?level=!error,warn`. It lives
// here, next to the delimiters, because every layer that splits a value has to
// agree on it, and this file is the one they all already import.

/** Operator name → its prefix. A value without a prefix means what it always did. */
export const OPERATOR_PREFIXES = {
  not: "!",
  is: "=",
  isNot: "!=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
} as const;

export type FilterOperator = keyof typeof OPERATOR_PREFIXES;

export const FILTER_OPERATORS = Object.keys(
  OPERATOR_PREFIXES,
) as FilterOperator[];

/**
 * Marks a value as literal: `?name=~!foo` searches for the text `!foo`. Only
 * read, and only written, on a field that has operators.
 */
export const LITERAL_PREFIX = "~";

/** A filter value with an operator. A plain value stays as it always was. */
export type OperatorValue<V = unknown> = {
  operator: FilterOperator;
  value: V;
};

export function isFilterOperator(value: unknown): value is FilterOperator {
  return (
    typeof value === "string" &&
    Object.prototype.hasOwnProperty.call(OPERATOR_PREFIXES, value)
  );
}

export function isOperatorValue(value: unknown): value is OperatorValue {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    !(value instanceof Date) &&
    "value" in value &&
    isFilterOperator((value as { operator?: unknown }).operator)
  );
}

/** `{ operator, value }` → both parts; a plain value → `operator: null`. */
export function splitOperator(value: unknown): {
  operator: FilterOperator | null;
  value: unknown;
} {
  return isOperatorValue(value)
    ? { operator: value.operator, value: value.value }
    : { operator: null, value };
}

// Longest first, so `!=foo` is `isNot`, not `not` of `=foo`.
const PREFIXES_BY_LENGTH = FILTER_OPERATORS.map(
  (operator) => [OPERATOR_PREFIXES[operator], operator] as const,
).sort((a, b) => b[0].length - a[0].length);

/** `">=500"` → `{ operator: "gte", rest: "500" }`; no prefix → `operator: null`. */
export function readOperatorPrefix(text: string): {
  operator: FilterOperator | null;
  rest: string;
} {
  for (const [prefix, operator] of PREFIXES_BY_LENGTH) {
    if (text.startsWith(prefix)) {
      return { operator, rest: text.slice(prefix.length) };
    }
  }
  return { operator: null, rest: text };
}

const STARTS_LIKE_OPERATOR = /^[!=<>~]/;

/** Escape text that would otherwise be read as an operator. */
export function escapeOperatorText(text: string): string {
  return STARTS_LIKE_OPERATOR.test(text) ? `${LITERAL_PREFIX}${text}` : text;
}

const COMPARISONS: readonly FilterOperator[] = ["gt", "gte", "lt", "lte"];
const ONE_NUMBER = /^-?\d+(\.\d+)?$/;

/**
 * Parse one encoded value of a field that allows `operators`. `parse` is the
 * field's own parser and only ever sees the part after the prefix.
 *
 * An operator the field does not allow is `null`, not a literal: `latency=!5`
 * must not quietly turn into something else.
 *
 * `parseItem` is the item parser of a list field (a slider). A comparison is
 * against exactly one number, which such a field holds as a list of one, so
 * its operand is read by `parseItem` and not split as a list: `>=-5` is
 * `[-5]`, and `>=100-500` is `null` rather than `[100, 500]` with the second
 * number ignored.
 */
export function parseOperatorText<T>(
  text: string,
  operators: readonly FilterOperator[],
  parse: (text: string) => T | null,
  parseItem?: (text: string) => unknown,
): T | OperatorValue<T> | null {
  const { operator, rest } = readOperatorPrefix(text);
  const literal = rest.startsWith(LITERAL_PREFIX)
    ? rest.slice(LITERAL_PREFIX.length)
    : rest;
  if (operator === null) return parse(literal);
  if (!operators.includes(operator) || literal === "") return null;
  if (parseItem && COMPARISONS.includes(operator)) {
    const item = ONE_NUMBER.test(literal) ? parseItem(literal) : null;
    return item == null ? null : { operator, value: [item] as T };
  }
  const value = parse(literal);
  if (value === null || (Array.isArray(value) && value.length === 0)) {
    return null;
  }
  return { operator, value };
}

/** The inverse of {@link parseOperatorText}. */
export function serializeOperatorText(
  value: unknown,
  serialize: (value: never) => string,
): string {
  const { operator, value: inner } = splitOperator(value);
  const raw = serialize(inner as never);
  if (raw === "") return "";
  const text = escapeOperatorText(raw);
  return operator === null ? text : `${OPERATOR_PREFIXES[operator]}${text}`;
}
