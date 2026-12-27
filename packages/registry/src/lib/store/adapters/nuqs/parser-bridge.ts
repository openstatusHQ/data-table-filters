/**
 * Parser Bridge - Converts BYOS schema to nuqs parsers
 *
 * This module bridges our schema field definitions to nuqs parser format.
 */

import {
  createParser,
  parseAsArrayOf,
  parseAsBoolean,
  parseAsInteger,
  parseAsString,
  parseAsStringLiteral,
  parseAsTimestamp,
  type ParserBuilder,
} from "nuqs/server";
import {
  ARRAY_DELIMITER,
  parseOperatorText,
  serializeOperatorText,
  splitOperator,
} from "../../../delimiters";
import { parseSortValue, serializeSortValue } from "../../schema/field";
import type {
  FieldBuilder,
  FieldConfig,
  SchemaDefinition,
} from "../../schema/types";

/**
 * Type mapping: Schema field type → nuqs ParserBuilder type
 */
export type SchemaToNuqsParsers<T extends SchemaDefinition> = {
  [K in keyof T]: T[K] extends FieldBuilder<infer U>
    ? ParserBuilder<U>
    : ParserBuilder<unknown>;
};

/**
 * Convert a single field config to a nuqs parser
 */
function fieldConfigToParser(
  config: FieldConfig<unknown>,
): ParserBuilder<unknown> {
  const { operators } = config;
  if (operators?.length) {
    // The field's own nuqs parser still does the value: only the prefix is
    // handled here, so a value without one is parsed and written exactly as
    // it is for a field without operators (bar the `~` literal escape).
    const native = fieldConfigToParser({ ...config, operators: undefined });
    // A list field (a slider) reads a comparison with its item parser: one
    // number, not a list split on the delimiter.
    const item = config.itemConfig && fieldConfigToParser(config.itemConfig);
    return createParser<unknown>({
      parse: (text) =>
        parseOperatorText(
          text,
          operators,
          (rest) => native.parse(rest),
          item && ((rest) => item.parse(rest)),
        ),
      serialize: (value) =>
        serializeOperatorText(value, (inner) => native.serialize(inner)),
      eq: (a, b) => {
        const left = splitOperator(a);
        const right = splitOperator(b);
        return (
          left.operator === right.operator &&
          native.eq(left.value as never, right.value as never)
        );
      },
    }) as ParserBuilder<unknown>;
  }

  switch (config.type) {
    case "string":
      return parseAsString as ParserBuilder<unknown>;

    case "number":
      return parseAsInteger as ParserBuilder<unknown>;

    case "boolean":
      return parseAsBoolean as ParserBuilder<unknown>;

    case "timestamp":
      return parseAsTimestamp as ParserBuilder<unknown>;

    case "stringLiteral":
      if (config.literals) {
        return parseAsStringLiteral(
          config.literals as unknown as readonly string[],
        ) as ParserBuilder<unknown>;
      }
      return parseAsString as ParserBuilder<unknown>;

    case "array":
      if (config.itemConfig) {
        const itemParser = fieldConfigToParser(config.itemConfig);
        return parseAsArrayOf(
          itemParser as ParserBuilder<string>,
          config.delimiter,
        ) as ParserBuilder<unknown>;
      }
      return parseAsArrayOf(
        parseAsString,
        config.delimiter,
      ) as ParserBuilder<unknown>;

    case "sort":
      // The same rule as `field.sort()`, so the URL adapter and the schema's
      // own parse agree on dotted column keys (`timing.dns.desc`).
      return createParser({
        parse: parseSortValue,
        serialize: serializeSortValue,
      }) as ParserBuilder<unknown>;

    case "multiSort":
      // A native array of the single parser, so the list is written with a
      // bare `,` like every other array (`?sort=latency.desc,date.asc`) and
      // compared by content. The adapter validates what it reads through the
      // field's own parse, which is where repeated columns are dropped.
      return parseAsArrayOf(
        createParser({
          parse: parseSortValue,
          serialize: serializeSortValue,
          eq: (a, b) => a.id === b.id && a.desc === b.desc,
        }),
        ARRAY_DELIMITER,
      ) as ParserBuilder<unknown>;

    default:
      return parseAsString as ParserBuilder<unknown>;
  }
}

/**
 * Apply default value to a nuqs parser
 */
function applyDefault(
  parser: ParserBuilder<unknown>,
  defaultValue: unknown,
): ParserBuilder<unknown> {
  if (defaultValue !== null && defaultValue !== undefined) {
    // Arrays default to empty array, not worth adding .withDefault
    if (Array.isArray(defaultValue) && defaultValue.length === 0) {
      return parser;
    }
    // Only apply withDefault for non-null primitive defaults
    if (
      typeof defaultValue === "string" ||
      typeof defaultValue === "number" ||
      typeof defaultValue === "boolean" ||
      defaultValue instanceof Date
    ) {
      return (
        parser as ParserBuilder<unknown> & {
          withDefault: (d: unknown) => ParserBuilder<unknown>;
        }
      ).withDefault(defaultValue);
    }
  }
  return parser;
}

/**
 * Convert a schema definition to nuqs parsers
 *
 * @example
 * ```typescript
 * const schema = createSchema({
 *   level: field.array(field.string()),
 *   latency: field.number(),
 * });
 *
 * // Type is inferred: { level: ParserBuilder<string[]>, latency: ParserBuilder<number> }
 * const parsers = schemaToNuqsParsers(schema.definition);
 * ```
 */
export function schemaToNuqsParsers<T extends SchemaDefinition>(
  schema: T,
): SchemaToNuqsParsers<T> {
  const parsers: Record<string, ParserBuilder<unknown>> = {};

  for (const [key, fieldBuilder] of Object.entries(schema)) {
    const config = fieldBuilder._config;
    let parser = fieldConfigToParser(config);
    parser = applyDefault(parser, config.defaultValue);
    parsers[key] = parser;
  }

  return parsers as SchemaToNuqsParsers<T>;
}

/**
 * Create a nuqs cache serializer from schema
 */
export function createSchemaSerializer(schema: SchemaDefinition) {
  const parsers = schemaToNuqsParsers(schema);

  return (state: Record<string, unknown>): string => {
    const params = new URLSearchParams();

    for (const [key, parser] of Object.entries(parsers)) {
      const value = state[key];
      if (value === null || value === undefined) continue;
      if (Array.isArray(value) && value.length === 0) continue;

      try {
        const serialized = (
          parser as { serialize?: (v: unknown) => string }
        ).serialize?.(value);
        if (serialized) {
          params.set(key, serialized);
        }
      } catch {
        // Skip invalid values
      }
    }

    const str = params.toString();
    return str ? `?${str}` : "";
  };
}
