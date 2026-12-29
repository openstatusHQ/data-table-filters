import {
  ARRAY_DELIMITER,
  escapeOperatorText,
  LITERAL_PREFIX,
  OPERATOR_PREFIXES,
  RANGE_DELIMITER,
  readOperatorPrefix,
  SLIDER_DELIMITER,
  splitOperator,
  type FilterOperator,
} from "@dtf/registry/lib/delimiters";
import { isArrayOfDates } from "@dtf/registry/lib/is-array";
import type {
  FieldBuilder,
  SchemaDefinition,
} from "@dtf/registry/lib/store/schema/types";
import type { ColumnFiltersState } from "@tanstack/react-table";
import type { DataTableFilterField } from "../types";

/**
 * Extracts the word from the given string at the specified caret position.
 */
export function getWordByCaretPosition({
  value,
  caretPosition,
}: {
  value: string;
  caretPosition: number;
}) {
  let start = caretPosition;
  let end = caretPosition;

  while (start > 0 && value[start - 1] !== " ") start--;
  while (end < value.length && value[end] !== " ") end++;

  const word = value.substring(start, end);
  return word;
}

/**
 * Quote a value if it contains spaces
 */
function quoteIfNeeded(val: string | number | boolean | undefined): string {
  const str = `${val}`;
  if (str.includes(" ")) {
    return `"${str}"`;
  }
  return str;
}

/**
 * The word being typed, split at its operator: `level:!err` on a field that
 * takes `!` is `{ word: "level:err", prefix: "!" }`. The suggestions are
 * matched against the word without the operator, and the operator is put back
 * in front of the one that is picked.
 *
 * A field without operators is left alone, so `!` stays part of what is typed.
 */
export function splitCommandWordOperator({
  word,
  schema,
}: {
  word: string;
  schema: SchemaDefinition;
}): { word: string; prefix: string } {
  const at = word.indexOf(":");
  const key = at === -1 ? "" : word.slice(0, at);
  const operators = Object.hasOwn(schema, key)
    ? (schema[key] as FieldBuilder<unknown>)._config.operators
    : undefined;
  const { operator, rest } = readOperatorPrefix(word.slice(at + 1));
  if (!operator || !operators?.includes(operator)) return { word, prefix: "" };
  return { word: `${key}:${rest}`, prefix: OPERATOR_PREFIXES[operator] };
}

/**
 * Whether a field of the command reads `operator`: what decides if the
 * command's footer explains it. Not so for a schema without operators, nor
 * for an operator that is only on fields the command leaves out — typed
 * there, it would be marked invalid.
 */
export function hasCommandOperator<TData>({
  schema,
  filterFields,
  operator,
}: {
  schema: SchemaDefinition;
  filterFields: DataTableFilterField<TData>[];
  operator: FilterOperator;
}): boolean {
  return (filterFields ?? []).some(
    ({ value }) =>
      typeof value === "string" &&
      Object.hasOwn(schema, value) &&
      Boolean(
        (schema[value] as FieldBuilder<unknown>)._config.operators?.includes(
          operator,
        ),
      ),
  );
}

export function replaceInputByFieldType<TData>({
  prev,
  currentWord,
  optionValue,
  value,
  field,
  operatorPrefix = "",
}: {
  prev: string;
  currentWord: string;
  optionValue?: string | number | boolean | undefined; // FIXME: use DataTableFilterField<TData>["options"][number];
  value: string;
  field: DataTableFilterField<TData>;
  /** The operator typed in `currentWord` (`!`), kept in front of the value. */
  operatorPrefix?: string;
}) {
  switch (field.type) {
    case "checkbox": {
      if (currentWord.includes(ARRAY_DELIMITER)) {
        const words = currentWord.split(ARRAY_DELIMITER);
        words[words.length - 1] = quoteIfNeeded(optionValue);
        const input = prev.replace(currentWord, words.join(ARRAY_DELIMITER));
        return `${input.trim()} `;
      }
      break;
    }
    case "slider": {
      if (currentWord.includes(SLIDER_DELIMITER)) {
        const words = currentWord.split(SLIDER_DELIMITER);
        words[words.length - 1] = `${optionValue}`;
        const input = prev.replace(currentWord, words.join(SLIDER_DELIMITER));
        return `${input.trim()} `;
      }
      break;
    }
    case "timerange": {
      if (currentWord.includes(RANGE_DELIMITER)) {
        const words = currentWord.split(RANGE_DELIMITER);
        words[words.length - 1] = `${optionValue}`;
        const input = prev.replace(currentWord, words.join(RANGE_DELIMITER));
        return `${input.trim()} `;
      }
      break;
    }
  }

  // Default: set a fresh filter value, quoting if it contains spaces
  const quotedValue = quoteIfNeeded(optionValue) || value;
  const input = prev.replace(
    currentWord,
    `${String(field.value)}:${operatorPrefix}${quotedValue}`,
  );
  return `${input.trim()} `;
}

export function getFieldOptions<TData>({
  field,
  facetedValue,
}: {
  field: DataTableFilterField<TData>;
  facetedValue?: Map<unknown, number>;
}) {
  switch (field.type) {
    case "slider": {
      if (field.options?.length) {
        return field.options
          .map(({ value }) => value)
          .sort((a, b) => Number(a) - Number(b))
          .filter(notEmpty);
      }
      // Use only the values that actually exist in the data to avoid
      // generating thousands of intermediate integers (e.g. salary 58k-155k).
      if (facetedValue?.size) {
        return Array.from(facetedValue.keys())
          .map(Number)
          .filter((n) => !isNaN(n))
          .sort((a, b) => a - b);
      }
      return [];
    }
    default: {
      return field.options?.map(({ value }) => value).filter(notEmpty) || [];
    }
  }
}

export function getFilterValue({
  value,
  search,
  currentWord,
}: {
  value: string;
  search: string;
  keywords?: string[] | undefined;
  currentWord: string;
}): number {
  /**
   * @example value "suggestion:public:true regions,ams,gru,fra"
   */
  if (value.startsWith("suggestion:")) {
    const rawValue = value.toLowerCase().replace("suggestion:", "");
    if (rawValue.includes(search)) return 1;
    return 0;
  }

  /** */
  if (value.toLowerCase().includes(currentWord.toLowerCase())) return 1;

  /**
   * @example checkbox [filter, query] = ["regions", "ams,gru,fra"]
   * @example slider [filter, query] = ["p95", "0-3000"]
   * @example input [filter, query] = ["name", "api"]
   */
  // Split on the FIRST colon only — values legitimately contain colons (urls,
  // timestamps), and `split(":")` would truncate the query at the second one.
  const lowerCurrentWord = currentWord.toLowerCase();
  const separatorIndex = lowerCurrentWord.indexOf(":");
  const filter =
    separatorIndex === -1
      ? lowerCurrentWord
      : lowerCurrentWord.slice(0, separatorIndex);
  const query =
    separatorIndex === -1
      ? undefined
      : lowerCurrentWord.slice(separatorIndex + 1);
  if (query && value.startsWith(`${filter}:`)) {
    if (query.includes(ARRAY_DELIMITER)) {
      /**
       * array of n elements
       * @example queries = ["ams", "gru", "fra"]
       */
      const queries = query.split(ARRAY_DELIMITER);
      const rawValue = value.toLowerCase().replace(`${filter}:`, "");
      if (
        queries.some((item, i) => item === rawValue && i !== queries.length - 1)
      )
        return 0;
      if (queries.some((item) => rawValue.includes(item))) return 1;
    }
    if (query.includes(SLIDER_DELIMITER)) {
      /**
       * range between 2 elements
       * @example queries = ["0", "3000"]
       */
      const queries = query.split(SLIDER_DELIMITER);
      const rawValue = value.toLowerCase().replace(`${filter}:`, "");

      const rawValueAsNumber = Number.parseInt(rawValue);
      const queryAsNumber = Number.parseInt(queries[0]);

      if (queryAsNumber < rawValueAsNumber) {
        if (rawValue.includes(queries[1])) return 1;
        return 0;
      }
      return 0;
    }
    const rawValue = value.toLowerCase().replace(`${filter}:`, "");
    if (rawValue.includes(query)) return 1;
  }
  return 0;
}

export function getFieldValueByType<TData>({
  field,
  value,
}: {
  field?: DataTableFilterField<TData>;
  value: unknown;
}) {
  if (!field) return null;

  switch (field.type) {
    case "slider": {
      if (Array.isArray(value)) {
        return value.join(SLIDER_DELIMITER);
      }
      return value;
    }
    case "checkbox": {
      if (Array.isArray(value)) {
        return value.join(ARRAY_DELIMITER);
      }
      // REMINER: inversed logic
      if (typeof value === "string") {
        return value.split(ARRAY_DELIMITER);
      }
      return value;
    }
    case "timerange": {
      if (Array.isArray(value)) {
        if (isArrayOfDates(value)) {
          return value.map((date) => date.getTime()).join(RANGE_DELIMITER);
        }
        return value.join(RANGE_DELIMITER);
      }
      if (value instanceof Date) {
        return value.getTime();
      }
      return value;
    }
    default: {
      return value;
    }
  }
}

export function notEmpty<TValue>(
  value: TValue | null | undefined,
): value is TValue {
  return value !== null && value !== undefined;
}

/**
 * Tokenize input string, respecting quoted values
 *
 * Examples:
 * - `name:john regions:ams` → [["name", "john"], ["regions", "ams"]]
 * - `name:"john doe" regions:ams` → [["name", "john doe"], ["regions", "ams"]]
 * - `url:"https://example.com/path with spaces"` → [["url", "https://example.com/path with spaces"]]
 */
export function tokenizeFilterInput(input: string): Array<[string, string]> {
  return scanFilterTokens(input.trim(), () => false).map(({ key, value }) => [
    key,
    value,
  ]);
}

type FilterToken = {
  /** Where the token starts in the input. */
  index: number;
  /** The whole token, as typed: `level:!error,warn`. */
  text: string;
  key: string;
  /**
   * What the field's parser is given. Without operators: the value, quotes
   * removed. With operators: the encoded value, `!error,warn`.
   */
  value: string;
};

// key:"value with spaces", key:'value with spaces', key:valueWithoutSpaces
const VALUE = /^(?:"([^"]*)"|'([^']*)'|(\S+))/;
// only the quoted forms: on a field with operators one may follow the
// operator, key:!"a b"
const QUOTED = /^(?:"([^"]*)"|'([^']*)')/;

/**
 * Every `key:value` in the input, in order.
 *
 * `hasOperators(key)` says whether that key's field takes filter operators.
 * For one that does not, a value is read exactly as it was before operators
 * existed. For one that does, an unquoted value is the encoded value as is
 * (`!error,warn`, `>=500`), and quotes make their content literal: `"!foo"` is
 * the text `!foo`, while `!"foo bar"` negates `foo bar`.
 */
function scanFilterTokens(
  input: string,
  hasOperators: (key: string) => boolean,
): FilterToken[] {
  const tokens: FilterToken[] = [];
  const keyRegex = /(\w+):/g;
  let match;
  while ((match = keyRegex.exec(input)) !== null) {
    const key = match[1];
    const rest = input.slice(keyRegex.lastIndex);
    let value: string | undefined;
    let length = 0;
    if (hasOperators(key)) {
      const { operator, rest: operand } = readOperatorPrefix(rest);
      const prefix = operator ? OPERATOR_PREFIXES[operator] : "";
      const quoted = QUOTED.exec(operand);
      const unquoted = quoted ? null : /^\S+/.exec(rest);
      if (quoted) {
        value = `${prefix}${escapeOperatorText(quoted[1] ?? quoted[2])}`;
        length = prefix.length + quoted[0].length;
      } else if (unquoted) {
        value = unquoted[0];
        length = unquoted[0].length;
      }
    } else {
      const found = VALUE.exec(rest);
      if (found) {
        value = found[1] ?? found[2] ?? found[3];
        length = found[0].length;
      }
    }
    // nothing after the colon: the next key is looked for after it
    if (value === undefined) continue;
    tokens.push({
      index: match.index,
      text: input.slice(match.index, keyRegex.lastIndex + length),
      key,
      value,
    });
    keyRegex.lastIndex += length;
  }
  return tokens;
}

function fieldHasOperators(schema: SchemaDefinition) {
  return (key: string) =>
    Object.hasOwn(schema, key) &&
    Boolean((schema[key] as FieldBuilder<unknown>)._config.operators?.length);
}

/**
 * A filter value as command text. Quotes if it contains spaces; on a field
 * with operators the operator stays outside the quotes (`!"foo bar"`), and a
 * literal that starts like an operator is quoted instead of escaped
 * (`"!foo"`, where the URL has `~!foo`).
 */
function serializeCommandValue(
  fieldBuilder: FieldBuilder<unknown>,
  value: unknown,
): string {
  const text = fieldBuilder._config.serialize(value);
  if (!text || !fieldBuilder._config.operators?.length) {
    return text ? serializeFilterValue(text) : text;
  }
  const { operator } = splitOperator(value);
  const prefix = operator ? OPERATOR_PREFIXES[operator] : "";
  const rest = text.slice(prefix.length);
  const escaped = rest.startsWith(LITERAL_PREFIX);
  const literal = escaped ? rest.slice(LITERAL_PREFIX.length) : rest;
  return escaped || literal.includes(" ")
    ? `${prefix}"${literal}"`
    : `${prefix}${literal}`;
}

/**
 * Serialize a value, adding quotes if it contains spaces
 */
export function serializeFilterValue(value: string): string {
  if (value.includes(" ")) {
    return `"${value}"`;
  }
  return value;
}

/**
 * Schema-based column filters parser for BYOS
 *
 * This parser works with the new schema system instead of nuqs ParserBuilder.
 */
export function columnFiltersParserFromSchema<TData>({
  schema,
  filterFields,
}: {
  schema: SchemaDefinition;
  filterFields: DataTableFilterField<TData>[];
}) {
  return {
    parse: (inputValue: string) => {
      // Use tokenizer that respects quoted values
      const tokens = scanFilterTokens(
        inputValue.trim(),
        fieldHasOperators(schema),
      );
      const values = tokens.reduce(
        (prev, { key, value }) => {
          prev[key] = value;
          return prev;
        },
        {} as Record<string, string>,
      );

      const searchParams = Object.entries(values).reduce(
        (prev, [key, value]) => {
          const fieldBuilder = schema[key] as FieldBuilder<unknown> | undefined;
          if (!fieldBuilder) return prev;

          let parsed = fieldBuilder._config.parse(value);
          if (parsed !== null) {
            // Slider fields expect [min, max] for inNumberRange — if a single
            // value is provided (e.g. "amount:1800"), duplicate it so the range
            // becomes [1800, 1800] (exact match).
            const field = filterFields?.find((f) => f.value === key);
            if (
              field?.type === "slider" &&
              Array.isArray(parsed) &&
              parsed.length === 1
            ) {
              parsed = [parsed[0], parsed[0]];
            }
            prev[key] = parsed;
          }
          return prev;
        },
        {} as Record<string, unknown>,
      );

      return searchParams;
    },
    serialize: (columnFilters: ColumnFiltersState) => {
      const values = columnFilters.reduce((prev, curr) => {
        const { commandDisabled } = filterFields?.find(
          (field) => curr.id === field.value,
        ) || { commandDisabled: true };
        const fieldBuilder = schema[curr.id] as
          | FieldBuilder<unknown>
          | undefined;

        if (commandDisabled || !fieldBuilder) return prev;

        // Wrap in quotes if value contains spaces
        const quotedValue = serializeCommandValue(fieldBuilder, curr.value);
        if (!quotedValue) return prev;

        return `${prev}${curr.id}:${quotedValue} `;
      }, "");

      return values;
    },
  };
}

/** One run of the command's text: plain, or a `key:value` the table filters by. */
export type CommandInputSegment =
  | { type: "text"; text: string }
  | {
      type: "filter";
      text: string;
      /**
       * `key:` — drawn muted, the value after it is not. An operator (`!`,
       * `>=`) is part of the value.
       */
      key: string;
      /**
       * The value does not parse for the field, so the table ignores it. That
       * includes an operator the field does not take, like `latency:!5`.
       */
      invalid: boolean;
    };

/**
 * Whether a parsed value is something `field` can filter by. Nothing parsed
 * (or a list whose every entry failed to) is not; neither is a checkbox value
 * outside the options the field declares, like `method:PST`. A checkbox
 * without declared options is filled from the data, which may not have loaded
 * the value yet, so anything goes there. An operator changes none of this: it
 * is the value under it that is checked.
 */
function isFilterFor<TData>(
  field: DataTableFilterField<TData>,
  parsed: unknown,
) {
  const { value } = splitOperator(parsed);
  const values = Array.isArray(value) ? value : [value];
  if (value == null || values.length === 0) return false;
  if (field.type !== "checkbox" || !field.options?.length) return true;
  const options = new Set(field.options.map((option) => String(option.value)));
  return values.every((v) => options.has(String(v)));
}

/**
 * Splits the command's text into the runs the input highlights. Joining every
 * `text` gives the input back unchanged — the highlight is drawn behind the
 * input, so a single dropped or added character would shift it off the glyphs.
 *
 * Only a `key:value` whose key is one of the command's fields is a filter: the
 * rest stays plain text (an unknown key, or a sentence for the AI command).
 * A filter is `invalid` when the table would ignore it or match nothing by it.
 * `currentWord` is the word being typed, which is never flagged as invalid.
 */
export function getCommandInputSegments<TData>({
  input,
  schema,
  filterFields,
  currentWord = "",
}: {
  input: string;
  schema: SchemaDefinition;
  filterFields: DataTableFilterField<TData>[];
  currentWord?: string;
}): CommandInputSegment[] {
  const segments: CommandInputSegment[] = [];
  const parser = columnFiltersParserFromSchema({ schema, filterFields });
  // The tokens the parser reads, so the two cannot drift apart. That includes
  // a key that starts mid-word: the parser has always read `a-level:error` as
  // `level:error`, so it is drawn as the filter it is.
  let at = 0;
  for (const token of scanFilterTokens(input, fieldHasOperators(schema))) {
    const { text, key, index } = token;
    const field = filterFields?.find((f) => f.value === key);
    if (!field) continue;
    if (index > at) {
      segments.push({ type: "text", text: input.slice(at, index) });
    }
    segments.push({
      type: "filter",
      text,
      key: `${key}:`,
      invalid:
        text !== currentWord && !isFilterFor(field, parser.parse(text)[key]),
    });
    at = index + text.length;
  }
  if (at < input.length) segments.push({ type: "text", text: input.slice(at) });
  return segments;
}

/**
 * The space that ends a filter, as the command's input holds it: an em space
 * (U+2003), which a one-glyph font draws wide enough for the filter's remove
 * button. Every other space stays a plain one. Only the input and the layer
 * drawn over it ever see it — the value handed to the app has plain spaces.
 */
export const COMMAND_SLOT = "\u2003";

/** The command's text as the app reads it: every slot a plain space again. */
export function toPlainCommandInput(input: string) {
  return input.replace(/\u2003/g, " ");
}

/**
 * The command's text as its input holds it: the space right after a filter
 * becomes a slot. Character for character the same length as the plain text,
 * so a caret offset means the same in both.
 */
export function slotCommandInput(segments: CommandInputSegment[]) {
  return segments
    .map((segment, i) =>
      segment.type === "text" &&
      segments[i - 1]?.type === "filter" &&
      segment.text[0] === " "
        ? `${COMMAND_SLOT}${segment.text.slice(1)}`
        : segment.text,
    )
    .join("");
}

/**
 * Where the filter at `segments[index]` sits in the command's text, the space
 * after it included, so removing the range leaves no double space behind.
 */
export function getCommandFilterRange(
  segments: CommandInputSegment[],
  index: number,
): [start: number, end: number] {
  let start = 0;
  for (let i = 0; i < index; i++) start += segments[i].text.length;
  const end = start + (segments[index]?.text.length ?? 0);
  const next = segments[index + 1];
  return [start, next?.type === "text" && next.text[0] === " " ? end + 1 : end];
}
