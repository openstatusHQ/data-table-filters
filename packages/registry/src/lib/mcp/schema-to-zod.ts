import type {
  FieldConfig,
  SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
import { z, type ZodTypeAny } from "zod";

const COMPARISONS: readonly string[] = ["gt", "gte", "lt", "lte"];

/** What `unwrap()` hands back: a schema to build on, without the methods. */
type InnerZod = z.core.$ZodType;

/** What a refused `sort` is answered with. */
export function sortableColumns(sortable: readonly string[]): string {
  return `Sortable columns: ${sortable.join(", ")}`;
}

/**
 * The tool's `sort` on a table that orders by several columns: one sort or a
 * list of them, always handed on as a list.
 *
 * One sort is accepted bare because that is what the tool took before the
 * table declared `multiSort`, and a caller written then still sends it. An
 * empty list is refused: leaving `sort` out is how a call asks for the
 * default order.
 */
export function sortListZod(
  sort: ZodTypeAny,
  sortable?: readonly string[],
): ZodTypeAny {
  return z
    .union(
      [sort, z.array(sort).min(1)],
      // A union that matches nothing answers "Invalid input", which hides
      // the entry's own message.
      sortable?.length ? { error: sortableColumns(sortable) } : undefined,
    )
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .optional()
    .describe(
      "One { id, desc }, or a list of them in order, the primary first",
    );
}

/**
 * The operand of a comparison on a list field (a slider, which holds
 * `[min, max]`): exactly one number, bare or as a list of one, handed on as
 * the list of one the rest of the stack compares against. The plain list type
 * would take `[100, 500]` and refuse `500`.
 */
function oneItemZod(item: InnerZod): ZodTypeAny {
  return z
    .union([item, z.array(item).length(1)])
    .transform((value) => (Array.isArray(value) ? value : [value]))
    .describe("Exactly one number to compare against");
}

/**
 * A field with operators: the plain value as before, or the same value under
 * one of the field's operators, `{ operator: "not", value: ["error"] }`.
 */
function operatorFieldToZod(
  config: FieldConfig<unknown>,
  operators: readonly string[],
): ZodTypeAny {
  const plain = fieldConfigToZod({ ...config, operators: undefined });
  const value = plain instanceof z.ZodOptional ? plain.unwrap() : plain;
  const under = (names: readonly string[], operand: InnerZod) =>
    z.object({
      operator: z.enum(names as [string, ...string[]]),
      value: operand,
    });

  // Only a list field compares against something other than its plain value.
  const item =
    config.type === "array" && config.itemConfig
      ? fieldConfigToZod(config.itemConfig)
      : undefined;
  const comparisons = item
    ? operators.filter((name) => COMPARISONS.includes(name))
    : [];
  const others = operators.filter((name) => !comparisons.includes(name));

  const members: InnerZod[] = [value];
  if (others.length > 0) members.push(under(others, value));
  if (item && comparisons.length > 0) {
    const one = item instanceof z.ZodOptional ? item.unwrap() : item;
    members.push(under(comparisons, oneItemZod(one)));
  }
  // A union that matches nothing answers "Invalid input". For a column with
  // a fixed set of values, say which ones it takes instead.
  const literals = config.literals ?? config.itemConfig?.literals;
  const field = z.union(
    members,
    literals?.length
      ? { error: allowedValues(literals, config.type === "array") }
      : undefined,
  );
  return comparisons.length > 0
    ? field
        .optional()
        .describe(
          `A [min, max] range, or one number under ${comparisons.join(", ")}: { operator: "${comparisons[0]}", value: 500 }`,
        )
    : field.optional();
}

/** `list`: the column takes several, so a bare value is the mistake. */
function allowedValues(literals: readonly unknown[], list = false): string {
  return `${list ? "Expected a list of" : "Allowed values"}: ${literals.join(", ")}`;
}

/** One `{ id, desc }`, with `id` limited to `sortable` when it is given. */
function sortZod(sortable: readonly string[] | undefined) {
  return z.object({
    id: sortable?.length
      ? z.enum(sortable as [string, ...string[]], {
          error: sortableColumns(sortable),
        })
      : z.string(),
    desc: z.boolean(),
  });
}

/**
 * Convert a single FieldConfig to its Zod equivalent.
 */
function fieldConfigToZod(
  config: FieldConfig<unknown>,
  options: SchemaToZodOptions = {},
): ZodTypeAny {
  const { operators } = config;
  if (operators?.length) return operatorFieldToZod(config, operators);

  switch (config.type) {
    case "string":
      return z.string().optional();
    case "number":
      return z.number().optional();
    case "boolean":
      return z.boolean().optional();
    case "timestamp":
      return z.number().optional().describe("Unix ms");
    case "stringLiteral":
      if (config.literals && config.literals.length > 0) {
        return z
          .enum(config.literals as unknown as [string, ...string[]], {
            error: allowedValues(config.literals),
          })
          .optional();
      }
      return z.string().optional();
    case "sort":
      return sortZod(options.sortable).optional();
    case "multiSort":
      return sortListZod(sortZod(options.sortable), options.sortable);
    case "array": {
      const itemZod = config.itemConfig
        ? fieldConfigToZod(config.itemConfig)
        : z.unknown();
      // Remove .optional() from item schema inside arrays
      const unwrapped =
        itemZod instanceof z.ZodOptional ? itemZod.unwrap() : itemZod;
      return z.array(unwrapped).optional();
    }
    default:
      return z.unknown().optional();
  }
}

export type SchemaToZodOptions = {
  /**
   * The columns a `sort` may name. Without it any string is taken, and a
   * misspelt column reaches the data source, which usually ignores it.
   */
  sortable?: readonly string[];
};

/**
 * Convert a SchemaDefinition to a Zod object schema for the `filters` parameter.
 * The SDK auto-converts Zod → JSON Schema for tools/list.
 */
export function schemaToZod(
  schema: SchemaDefinition,
  options: SchemaToZodOptions = {},
): z.ZodObject<Record<string, ZodTypeAny>> {
  const shape: Record<string, ZodTypeAny> = {};
  for (const [key, fieldBuilder] of Object.entries(schema)) {
    shape[key] = fieldConfigToZod(fieldBuilder._config, options);
  }
  return z.object(shape);
}
