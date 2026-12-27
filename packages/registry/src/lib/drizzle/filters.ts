import type {
  FilterOp,
  Filters,
  FilterSelection,
} from "@dtf/registry/lib/filters";
import {
  and,
  between,
  eq,
  gt,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  sql,
  type Column,
  type SQL,
} from "drizzle-orm";
import type { ColumnMapping } from "./types";

/**
 * Compile one canonical op to SQL.
 *
 * Exhaustive over the `FilterOp` members with no default branch. The op
 * union is closed precisely so that adding another fails to compile here
 * instead of silently matching nothing.
 *
 * Nothing in this function inspects the shape of a filter *value* — it only
 * ever sees an op that the declared semantics already chose. That is why a
 * numeric checkbox can no longer compile to `BETWEEN`.
 */
function toSQL(op: FilterOp, column: Column): SQL {
  switch (op.op) {
    case "substring":
      // Case-insensitive, matching the in-memory engine.
      // NOTE: LIKE metacharacters in the value are deliberately not escaped —
      // see `sql-injection.test.ts`, which pins this as safe-but-broadening.
      return ilike(column, `%${op.value}%`);

    case "equals":
      return eq(column, op.value);

    case "oneOf":
      return inArray(column, op.values);

    case "overlaps": {
      // Postgres array overlap. The column is a set on both sides.
      //
      // The literal is cast to the column's OWN array type, read off the
      // schema. `&&` resolves no implicit casts whatsoever: `integer[] &&
      // text[]` is a type error, and so is `integer[] && numeric[]`. This used
      // to emit `::text[]` unconditionally, so `col.array(col.number())` — a
      // combination the builder permits and its docstring endorses — failed at
      // query time with `operator does not exist`.
      //
      // Deriving the cast from the declared `itemKind` cannot work either: a
      // `number` item says nothing about whether the column is `integer[]`,
      // `bigint[]` or `double precision[]`, and Postgres rejects all three
      // mismatches. The column knows, so the column is asked.
      //
      // `sql.raw` is safe here for the same reason `${column}` is: the type
      // comes from the Drizzle schema, never from a request.
      const arrayType = column.getSQLType();
      return sql`${column} && ARRAY[${sql.join(
        op.values.map((value) => sql`${value}`),
        sql`, `,
      )}]::${sql.raw(arrayType)}`;
    }

    case "numberRange":
      return between(column, op.min, op.max);

    case "dateRange":
      return and(gte(column, op.from), lte(column, op.to))!;

    case "not":
      // `IS NOT TRUE` rather than `NOT (...)`: the inner condition is NULL for
      // a NULL cell, and `NOT NULL` is NULL, which would drop the row. The
      // complement of "matches" has to keep it, as the in-memory engine does.
      return sql`(${toSQL(op.of, column)}) is not true`;

    case "compare":
      switch (op.cmp) {
        case "gt":
          return gt(column, op.value);
        case "gte":
          return gte(column, op.value);
        case "lt":
          return lt(column, op.value);
        case "lte":
          return lte(column, op.value);
      }
  }
}

/**
 * Build WHERE conditions from declared filter semantics and a column mapping.
 *
 * @param filters - The declared semantics, from `defineFilters(...)`
 * @param values  - Current filter values from parsed search params
 * @param mapping - Maps filter keys to Drizzle columns
 * @param selection - `{ only, exclude }` to limit keys (for the three-pass strategy)
 */
export function buildWhereConditions(
  filters: Filters,
  values: Record<string, unknown>,
  mapping: ColumnMapping,
  selection?: FilterSelection,
): SQL[] {
  const conditions: SQL[] = [];
  for (const op of filters.plan(values, selection)) {
    const column = mapping[op.key];
    if (!column) continue;
    conditions.push(toSQL(op, column));
  }
  return conditions;
}
