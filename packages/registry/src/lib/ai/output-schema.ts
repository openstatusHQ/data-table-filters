import type { FilterOperator } from "@dtf/registry/lib/delimiters";
import { filterOperatorsFor } from "@dtf/registry/lib/filters/normalize";
import {
  resolveColumn,
  type ResolvedColumn,
  type TableSchemaDefinition,
} from "@dtf/registry/lib/table-schema";
import { z } from "zod";

export type AIOperatorOptions = {
  /**
   * The filter operators the model may use (`{ operator: "not", value }`),
   * each on the filter types that take it. Omitted means none: the output is
   * plain values only, as before. List what the table's filter schema was
   * generated with.
   */
  operators?: readonly FilterOperator[];
};

/** The operators of `enabled` that a column's filter takes. */
export function aiOperatorsFor(
  column: Pick<ResolvedColumn, "kind" | "filter">,
  enabled: readonly FilterOperator[] | undefined,
): FilterOperator[] {
  if (!enabled?.length || !column.filter) return [];
  return filterOperatorsFor({
    type: column.filter.type,
    kind: column.kind,
  }).filter((operator) => enabled.includes(operator));
}

/**
 * Generates a Zod schema for LLM structured output from a table schema.
 *
 * Each filterable column becomes an optional field in the output schema:
 * - `input` (string) → `z.string().optional()`
 * - `input` (number) → `z.number().optional()`
 * - `checkbox` (enum) → `z.array(z.enum([...values])).optional()`
 * - `checkbox` (boolean) → `z.array(z.enum(["true", "false"])).optional()`
 * - `checkbox` (number) → `z.array(z.number()).optional()`
 * - `slider` → `z.tuple([z.number(), z.number()]).optional()`
 * - `timerange` → `z.tuple([z.string(), z.string()]).optional()`
 *
 * Command-disabled columns are intentionally included so the AI can infer
 * filters that aren't available in the command palette (e.g. date ranges).
 *
 * With `options.operators`, a field that takes one of them also accepts
 * `{ operator, value }`: the same value as above under the operator, except
 * on a slider, whose comparison takes a list of exactly one number (`[500]`,
 * the shape the table's filter state holds).
 */
export function generateAIOutputSchema(
  schema: TableSchemaDefinition,
  options?: AIOperatorOptions,
) {
  const shape: Record<string, z.ZodType> = {};

  for (const [key, builder] of Object.entries(schema)) {
    const config = resolveColumn(builder);
    if (!config.filter) continue;

    const filterType = config.filter.type;
    const desc = config.description || config.label || key;

    switch (filterType) {
      case "input": {
        if (config.kind === "number") {
          shape[key] = z.number().optional().describe(desc);
        } else {
          shape[key] = z.string().optional().describe(desc);
        }
        break;
      }

      case "checkbox": {
        const options = config.filter.options;
        if (options && options.length >= 2) {
          const values = options.map((o) => String(o.value));
          shape[key] = z
            .array(z.enum(values as [string, ...string[]]))
            .optional()
            .describe(desc);
        } else if (options && options.length === 1) {
          shape[key] = z
            .array(z.literal(String(options[0]!.value)))
            .optional()
            .describe(desc);
        } else if (config.kind === "number") {
          shape[key] = z.array(z.number()).optional().describe(desc);
        } else {
          shape[key] = z.array(z.string()).optional().describe(desc);
        }
        break;
      }

      case "slider": {
        const parts = [desc];
        if (
          config.filter.min !== undefined ||
          config.filter.max !== undefined
        ) {
          const bounds = [];
          if (config.filter.min !== undefined)
            bounds.push(`min: ${config.filter.min}`);
          if (config.filter.max !== undefined)
            bounds.push(`max: ${config.filter.max}`);
          parts.push(`Range: ${bounds.join(", ")}`);
        }
        if (config.filter.unit) parts.push(`Unit: ${config.filter.unit}`);

        shape[key] = z
          .tuple([z.number(), z.number()])
          .optional()
          .describe(parts.join(". "));
        break;
      }

      case "timerange": {
        shape[key] = z
          .tuple([z.string(), z.string()])
          .optional()
          .describe(desc + ". ISO 8601 datetime strings [start, end].");
        break;
      }
    }

    const operators = aiOperatorsFor(config, options?.operators);
    const plain = shape[key];
    if (operators.length > 0 && plain instanceof z.ZodOptional) {
      const value =
        filterType === "slider" ? z.tuple([z.number()]) : plain.unwrap();
      shape[key] = z
        .union([
          plain.unwrap(),
          z.object({
            operator: z.enum(operators as [string, ...string[]]),
            value,
          }),
        ])
        .optional()
        .describe(plain.description ?? desc);
    }
  }

  return z.object(shape as z.core.$ZodLooseShape);
}
