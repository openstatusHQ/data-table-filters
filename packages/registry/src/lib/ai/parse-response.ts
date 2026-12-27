import { isOperatorValue } from "@dtf/registry/lib/delimiters";
import {
  resolveColumn,
  type TableSchemaDefinition,
} from "@dtf/registry/lib/table-schema";
import { aiOperatorsFor, type AIOperatorOptions } from "./output-schema";

type ResolvedColumn = ReturnType<typeof resolveColumn>;
type ColumnFilter = NonNullable<ResolvedColumn["filter"]>;

/** One plain value, validated for its column; `undefined` when unusable. */
function parsePlainValue(
  config: ResolvedColumn,
  filter: ColumnFilter,
  value: unknown,
): unknown {
  const filterType = filter.type;
  switch (filterType) {
    case "input": {
      if (config.kind === "number") {
        if (typeof value === "number") {
          return value;
        }
      } else {
        if (typeof value === "string" && value.length > 0) {
          return value;
        }
      }
      break;
    }

    case "checkbox": {
      if (!Array.isArray(value)) break;
      if (value.length === 0) break;

      const options = filter.options;
      if (options && options.length > 0) {
        // Build a map from string representation to original typed value
        const optionMap = new Map(
          options.map((o) => [String(o.value), o.value]),
        );
        // Match AI strings against allowed values, coerce back to original type
        const valid = value
          .map(String)
          .filter((v) => optionMap.has(v))
          .map((v) => optionMap.get(v)!);
        if (valid.length > 0) {
          return valid;
        }
      } else {
        return value;
      }
      break;
    }

    case "slider": {
      if (!Array.isArray(value)) break;
      if (value.length < 2) break;

      let [min, max] = value as [number, number];
      if (typeof min !== "number" || typeof max !== "number") break;

      // Clamp to bounds
      if (filter.min !== undefined) {
        min = Math.max(min, filter.min);
      }
      if (filter.max !== undefined) {
        max = Math.min(max, filter.max);
      }

      if (min > max) break;

      return [min, max];
    }

    case "timerange": {
      if (!Array.isArray(value)) break;
      if (value.length < 2) break;

      const [startStr, endStr] = value as [string, string];
      if (typeof startStr !== "string" || typeof endStr !== "string") break;

      const start = new Date(startStr);
      const end = new Date(endStr);

      if (isNaN(start.getTime()) || isNaN(end.getTime())) break;
      if (start > end) break;

      return [start, end];
    }
  }
  return undefined;
}

/**
 * A value under an operator, in the shape the table's filter state holds: the
 * plain value, except that a slider's comparison is against one number, held
 * as a list of one (what `latency:>=500` parses to, and what the output
 * schema asks for). A model that sends the bare number instead is still
 * understood. The number is not clamped to the slider's bounds: `< 99999`
 * clamped to a max of 5000 would stop matching 5000 itself.
 */
function parseOperatorValue(
  config: ResolvedColumn,
  filter: ColumnFilter,
  value: unknown,
): unknown {
  if (filter.type !== "slider") return parsePlainValue(config, filter, value);
  const numbers = Array.isArray(value) ? value : [value];
  const [bound] = numbers;
  if (numbers.length !== 1) return undefined;
  if (typeof bound !== "number" || Number.isNaN(bound)) return undefined;
  return [bound];
}

/**
 * Validates and coerces a complete LLM response into clean filter state.
 *
 * - Strips fields not in the schema or not filterable
 * - Converts ISO date strings to Date objects for timerange fields
 * - Validates checkbox values against allowed options
 * - Clamps slider ranges to min/max bounds (a comparison is left as it is)
 * - Keeps `{ operator, value }` only for an operator listed in
 *   `options.operators` that the field's filter type takes, with the value
 *   under it validated the same way; without the option it is dropped
 * - Returns `null` if the response is empty (no valid filters)
 */
export function parseAIResponse(
  schema: TableSchemaDefinition,
  response: Record<string, unknown>,
  options?: AIOperatorOptions,
): Record<string, unknown> | null {
  const result: Record<string, unknown> = {};
  let hasFields = false;

  for (const [key, builder] of Object.entries(schema)) {
    const config = resolveColumn(builder);
    if (!config.filter) continue;

    const value = response[key];
    if (value === undefined || value === null) continue;

    let parsed: unknown;
    if (isOperatorValue(value)) {
      if (
        !aiOperatorsFor(config, options?.operators).includes(value.operator)
      ) {
        continue;
      }
      const inner = parseOperatorValue(config, config.filter, value.value);
      parsed =
        inner === undefined
          ? undefined
          : { operator: value.operator, value: inner };
    } else {
      parsed = parsePlainValue(config, config.filter, value);
    }

    if (parsed !== undefined) {
      result[key] = parsed;
      hasFields = true;
    }
  }

  return hasFields ? result : null;
}
