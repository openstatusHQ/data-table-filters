import type {
  FilterOp,
  Filters,
  FilterSelection,
} from "@dtf/registry/lib/filters";
import { and, identifier, joinSql, literal, sqlConst, type Sql } from "./sql";

/**
 * Schema key → ClickHouse column name.
 *
 * @example
 * const columnMapping = {
 *   level: "level",
 *   date: "timestamp",
 *   "timing.dns": "timing_dns",
 * } satisfies TinybirdColumnMapping;
 */
export type TinybirdColumnMapping = Record<string, string>;

/**
 * One canonical op as ClickHouse SQL.
 *
 * Exhaustive over the `FilterOp` members with no default branch, like
 * every other engine: a new op fails to compile here.
 */
export function opToSql(op: FilterOp, column: string): Sql {
  const col = identifier(column).sql;
  switch (op.op) {
    case "substring":
      // Case-insensitive, matching the other engines. A plain substring
      // search: `%` and `_` in the value mean themselves, not wildcards.
      return sqlConst(
        `positionCaseInsensitiveUTF8(${col}, ${literal(op.value).sql}) > 0`,
      );

    case "equals":
      return sqlConst(`${col} = ${literal(op.value).sql}`);

    case "oneOf":
      return sqlConst(
        `${col} IN (${joinSql(op.values.map(literal), ", ").sql})`,
      );

    case "overlaps":
      // Array column: any member in the set.
      return sqlConst(
        `hasAny(${col}, [${joinSql(op.values.map(literal), ", ").sql}])`,
      );

    case "numberRange":
      return sqlConst(
        `${col} BETWEEN ${literal(op.min).sql} AND ${literal(op.max).sql}`,
      );

    case "dateRange":
      return sqlConst(
        `${col} >= ${literal(op.from).sql} AND ${col} <= ${literal(op.to).sql}`,
      );

    case "not":
      // The inner condition is NULL for a NULL cell, and `NOT NULL` is NULL,
      // which would drop the row. `ifNull(..., 0)` reads "unknown" as "does
      // not match", so its complement keeps the row, like the other engines.
      return sqlConst(`NOT ifNull((${opToSql(op.of, column).sql}), 0)`);

    case "compare": {
      const sign = { gt: ">", gte: ">=", lt: "<", lte: "<=" }[op.cmp];
      return sqlConst(`${col} ${sign} ${literal(op.value).sql}`);
    }
  }
}

/**
 * The conditions for `values`, one per filter that applies. A key missing
 * from the mapping is skipped; the handler refuses such a mapping up front.
 */
export function buildConditions(
  filters: Filters,
  values: Record<string, unknown>,
  mapping: TinybirdColumnMapping,
  selection?: FilterSelection,
): Sql[] {
  const conditions: Sql[] = [];
  for (const op of filters.plan(values, selection)) {
    const column = mapping[op.key];
    if (!column) continue;
    conditions.push(opToSql(op, column));
  }
  return conditions;
}

/** The conditions joined with AND, or `undefined` when there are none. */
export function buildWhere(
  filters: Filters,
  values: Record<string, unknown>,
  mapping: TinybirdColumnMapping,
  selection?: FilterSelection,
): Sql | undefined {
  return and(buildConditions(filters, values, mapping, selection));
}
