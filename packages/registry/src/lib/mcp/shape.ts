import type { FacetMetadataSchema } from "@dtf/registry/lib/data-table/types";
import { z } from "zod";

/**
 * What an agent reads is paid for in tokens, so a tool result is cut to what
 * was asked for: the columns it named, and the most frequent values of each
 * facet instead of every distinct one.
 */

/** Values returned per facet when a call does not say. */
export const DEFAULT_FACET_LIMIT = 20;

/** A facet as the tool returns it: its top values, and what was left out. */
export type ToolFacet = FacetMetadataSchema & {
  /** How many distinct values the facet has, before the cut. */
  distinct: number;
  /** Present, and true, when `rows` holds fewer values than `distinct`. */
  truncated?: true;
};

export const FACET_LIMIT_DESCRIPTION = `With format "metadata": how many values to return per column, most frequent first (default ${DEFAULT_FACET_LIMIT}). Each facet reports \`distinct\`, the number of values it has, and \`truncated\` when some were left out; \`min\` and \`max\` always cover every value.`;

export const COLUMNS_DESCRIPTION =
  "Return only these columns of each row. Leave it out for every column.";

/** Added for the handler that does not know the table's columns. */
export const MISSING_COLUMNS_DESCRIPTION =
  "A result lists under `missingColumns` any name that no returned row has (misspelt, or empty on this page), with `availableColumns`.";

export const facetLimitZod = z
  .number()
  .int()
  .positive()
  .optional()
  .describe(FACET_LIMIT_DESCRIPTION);

/** A call named a column the table does not have. The message is for the agent. */
export class UnknownColumnError extends Error {}

/**
 * Each facet cut to its `limit` most frequent values. Values that tie keep
 * the order the data source gave them. `total`, `min` and `max` are passed
 * through: they describe the whole facet, not the values that are left.
 */
export function limitFacets(
  facets: Record<string, FacetMetadataSchema> | undefined,
  limit: number = DEFAULT_FACET_LIMIT,
): Record<string, ToolFacet> {
  const out: Record<string, ToolFacet> = {};
  for (const [key, facet] of Object.entries(facets ?? {})) {
    const distinct = facet.rows.length;
    if (distinct <= limit) {
      out[key] = { ...facet, distinct };
      continue;
    }
    // `sort` is stable, so ties stay in source order.
    const rows = [...facet.rows]
      .sort((a, b) => b.total - a.total)
      .slice(0, limit);
    out[key] = { ...facet, rows, distinct, truncated: true };
  }
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A row's value for a column key. The key itself wins (`"timing.dns"` as a
 * flat key); otherwise a dotted key addresses a nested value. Only own
 * properties are read, so `__proto__` and friends find nothing.
 */
function readColumn(
  row: Record<string, unknown>,
  key: string,
): { found: boolean; value?: unknown } {
  if (Object.hasOwn(row, key)) return { found: true, value: row[key] };
  if (!key.includes(".")) return { found: false };
  let current: unknown = row;
  for (const segment of key.split(".")) {
    if (!isRecord(current) || !Object.hasOwn(current, segment)) {
      return { found: false };
    }
    current = current[segment];
  }
  return { found: true, value: current };
}

/** What {@link pickColumns} hands back. */
export type PickedColumns<R> = {
  rows: R[] | Record<string, unknown>[];
  /**
   * Named columns that no returned row has, with the columns the rows do
   * have. Only without `known`, where the rows are the only evidence: the
   * name may be misspelt, or a real column that is empty on this page.
   */
  missing?: { columns: string[]; available: string[] };
};

/**
 * Rows cut to the named columns, each under the key it was asked by. A row
 * that lacks a column simply has no such key (an optional cell).
 *
 * When `known` is given (the table's column keys), a name outside it is
 * refused. Without it the rows cannot tell a misspelt column from a sparse
 * one (`message`, set on a few rows only), so nothing is refused: a name no
 * returned row has is reported as `missing`, for the agent to judge.
 */
export function pickColumns<R>(
  rows: readonly R[],
  columns: readonly string[] | undefined,
  known?: readonly string[],
): PickedColumns<R> {
  if (!columns || columns.length === 0) return { rows: [...rows] };

  if (known) {
    const unknown = columns.filter((key) => !known.includes(key));
    if (unknown.length > 0) {
      throw new UnknownColumnError(
        `Unknown column${unknown.length > 1 ? "s" : ""}: ${unknown.join(", ")}. Available columns: ${known.join(", ")}.`,
      );
    }
  }

  const seen = new Set<string>();
  const picked = rows.map((row) => {
    const out: Record<string, unknown> = {};
    if (!isRecord(row)) return out;
    for (const key of columns) {
      const cell = readColumn(row, key);
      if (!cell.found) continue;
      out[key] = cell.value;
      seen.add(key);
    }
    return out;
  });

  if (known || rows.length === 0) return { rows: picked };
  const absent = columns.filter((key) => !seen.has(key));
  if (absent.length === 0) return { rows: picked };
  const available = new Set<string>();
  for (const row of rows) {
    if (isRecord(row)) for (const key of Object.keys(row)) available.add(key);
  }
  return {
    rows: picked,
    missing: { columns: absent, available: [...available] },
  };
}
