import type { FilterOperator, OperatorValue } from "../delimiters";
import type {
  ColBuilder,
  ColKind,
  FilterType,
  TableSchemaDefinition,
} from "../table-schema/types";

export type { ColKind, FilterOperator, FilterType, OperatorValue };

/** The member type of a checkbox filter: the item type for an array column. */
type FilterItem<T> =
  NonNullable<T> extends readonly (infer U)[] ? U : NonNullable<T>;

/**
 * The value one column's filter accepts, from its `ColBuilder<T, F>`.
 *
 * Mirrors `normalize`: dispatch is on the declared filter type, and the
 * member type comes from the column's data type — so a checkbox on
 * `col.enum(LEVELS)` only accepts members of `LEVELS`. Distributes over `F`,
 * so a column whose filter type was never narrowed (`col.number()` allows
 * three) accepts any of them.
 *
 * A checkbox on a non-scalar member type is `never`: `col.array()` takes any
 * item builder, so `col.array(col.record())` type-checks, but `normalize` has
 * nothing to compare a record against. Advertising the member type there
 * would promise a filter the engine cannot plan.
 *
 * This is the plain value. At runtime each filter also takes
 * `{ operator, value }` ({@link OperatorValue}) with the operators
 * `filterOperatorsFor` lists for its type; that shape is not part of this
 * type, so a hand-written declaration that uses one says so with a cast.
 */
export type FilterValueFor<T, F extends FilterType> = F extends "input"
  ? NonNullable<T> extends number
    ? number
    : string
  : F extends "checkbox"
    ? [FilterItem<T>] extends [Scalar]
      ? FilterItem<T> | readonly FilterItem<T>[]
      : never
    : F extends "slider"
      ? number | readonly [number, number]
      : F extends "timerange"
        ? Date | readonly [Date, Date]
        : never;

/**
 * The filter values a table schema accepts, keyed by filterable column.
 *
 * Columns that are `.notFilterable()` (or `col.record()` / `col.select()`,
 * which never are) are absent, so a key typo or a guard on an unfilterable
 * column is a compile error — the same rule `defineActions` enforces at
 * runtime for a `when` clause.
 */
export type FilterValues<TSchema extends TableSchemaDefinition> = {
  [K in keyof TSchema as TSchema[K] extends ColBuilder<unknown, infer F>
    ? [F] extends [never]
      ? never
      : K
    : never]: TSchema[K] extends ColBuilder<infer T, infer F>
    ? FilterValueFor<T, F>
    : never;
};

/** A value a filter can compare against. */
export type Scalar = string | number | boolean;

/**
 * A column's declared filter semantics, flattened to plain data.
 *
 * This is the whole input to the normalization table. Backends never see
 * anything else about a column, which is what stops them re-deriving semantics
 * from the runtime shape of a value.
 */
export type FilterSpec = {
  /** Dot-notation — the ONE identity space, matching the table schema key. */
  key: string;
  type: FilterType;
  kind: ColKind;
  /** Present when `kind === "array"`. */
  itemKind?: ColKind;
  options?: readonly Scalar[];
  min?: number;
  max?: number;
};

/**
 * The six ops a plain value (no operator) can become. `not` wraps one of them.
 */
export type PlainFilterOp =
  /** Case-insensitive substring match. */
  | { op: "substring"; key: string; value: string }
  | { op: "equals"; key: string; value: Scalar }
  /** Scalar column, value ∈ set. */
  | { op: "oneOf"; key: string; values: Scalar[] }
  /** Array column, column ∩ set ≠ ∅. */
  | { op: "overlaps"; key: string; values: Scalar[] }
  /** Inclusive on both ends. */
  | { op: "numberRange"; key: string; min: number; max: number }
  /** Inclusive on both ends. */
  | { op: "dateRange"; key: string; from: Date; to: Date };

/**
 * The canonical, backend-neutral operation set.
 *
 * CLOSED union — exactly eight members: the six plain ops, plus `not` and
 * `compare` (spec 0.1.0, filter operators). Every backend implements all of
 * them with an exhaustive switch and no default branch, so adding another is a
 * compile error at every backend rather than a silent fallthrough. That is the
 * point of the design, not a defect: a new op is a breaking change to every
 * engine.
 */
export type FilterOp =
  | PlainFilterOp
  /**
   * The exact complement of `of`: every row `of` does not match, including
   * rows whose cell is null or missing.
   */
  | { op: "not"; key: string; of: PlainFilterOp }
  /** Strict or inclusive comparison against one number. A null cell never matches. */
  | {
      op: "compare";
      key: string;
      cmp: "gt" | "gte" | "lt" | "lte";
      value: number;
    };

/** Restrict which keys `plan` / `matches` consider. */
export type FilterSelection = {
  only?: readonly string[];
  exclude?: readonly string[];
};
