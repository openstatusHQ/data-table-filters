import { evaluateIntervalMs } from "@dtf/registry/lib/data-table/interval";
import type { FacetMetadataSchema } from "@dtf/registry/lib/data-table/types";
import type { Filters, FilterSpec } from "@dtf/registry/lib/filters";
import { toSortList } from "@dtf/registry/lib/store/schema/field";
import type { TinybirdQuery } from "./client";
import { buildConditions, type TinybirdColumnMapping } from "./filters";
import {
  and,
  dateLiteral,
  identifier,
  literal,
  sqlConst,
  where,
  type Sql,
} from "./sql";

/**
 * Sort descriptor matching the URL state shape: what `search.sort` holds with
 * `field.sort()`.
 */
export type TinybirdSortDescriptor = { id: string; desc: boolean } | null;

/**
 * Several sorts, the primary first: what `search.sort` holds with
 * `field.multiSort()`. The handler orders by either.
 */
export type TinybirdSortList = readonly { id: string; desc: boolean }[];

/**
 * Everything a caller needs to write its own aggregate SQL against the same
 * filtered set the handler queried — the Tinybird twin of `DrizzleQueryScope`.
 */
export type TinybirdQueryScope = {
  readonly query: TinybirdQuery;
  /** The datasource, already quoted: drop it straight into `FROM`. */
  readonly from: Sql;
  readonly columns: TinybirdColumnMapping;
  /** The fully filtered set. */
  readonly where: Sql | undefined;
  /** The set slider bounds are computed over (date + non-slider filters). */
  readonly whereWithoutSliders: Sql | undefined;
  /** Resolved from an explicit date filter, else from MIN/MAX of the set. */
  readonly range: { from: Date; to: Date } | null;
  /** Bucket size for `range`, with the interval ladder already applied. */
  readonly bucketMs: number;
  /** The ClickHouse column rows are paged by. */
  readonly cursorColumn: string;
};

export type TinybirdHandlerConfig = {
  /** `tinybirdQuery({ baseUrl, token })`, or any function with that shape. */
  query: TinybirdQuery;
  /** The datasource (or materialized view) to read. */
  datasource: string;
  /** Built with `defineFilters(tableSchema.definition | schemaJson | specs)`. */
  filters: Filters;
  /** Schema key → ClickHouse column. Also the row projection. */
  columnMapping: TinybirdColumnMapping;
  /**
   * The schema key rows are paged by: a `DateTime` / `DateTime64` column.
   * Cursors are epoch milliseconds, so use millisecond precision or coarser:
   * rows that differ only below a millisecond can fall between two pages.
   */
  cursorColumn: string;
  /**
   * The schema key rows are ordered by last, to break ties on the cursor
   * column — a unique id. Without it, rows sharing a timestamp keep their
   * page but can swap places between refetches.
   */
  tiebreakColumn?: string;
  defaultSize?: number;
  /**
   * The largest page a request can ask for; `size` comes from the URL and
   * goes into `LIMIT`. Defaults to 500.
   */
  maxSize?: number;
  /**
   * Extra fields merged into each row, keyed by the name they appear under: a
   * column name, or an expression built with `sqlConst`. Never filtered or
   * sorted.
   */
  select?: Record<string, string | Sql>;
};

export type TinybirdHandlerResult<TRow = Record<string, unknown>> = {
  /** Keyed by SCHEMA keys — `"timing.dns"`, never `timing_dns`. */
  data: TRow[];
  facets: Record<string, FacetMetadataSchema>;
  totalRowCount: number;
  filterRowCount: number;
  nextCursor: number | null;
  prevCursor: number | null;
  scope: TinybirdQueryScope;
};

/** Pass groupings for the three-pass strategy, as in the Drizzle handler. */
function deriveKeys(filters: Filters) {
  const sliderKeys: string[] = [];
  const facetKeys: string[] = [];
  const dateKeys: string[] = [];
  for (const { key, type } of filters.specs) {
    if (type === "slider") {
      sliderKeys.push(key);
      facetKeys.push(key);
    }
    if (type === "checkbox" || type === "input") facetKeys.push(key);
    if (type === "timerange") dateKeys.push(key);
  }
  return { sliderKeys, facetKeys, dateKeys };
}

function toNumber(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

function toDate(value: unknown): Date | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value;
  return null;
}

function cursorValue(value: unknown): number | null {
  if (value instanceof Date) return value.getTime();
  if (typeof value === "number") return value;
  return null;
}

/**
 * A query handler over one Tinybird datasource: three-pass filtering, facets,
 * counts and cursor pagination, answering exactly what `createDrizzleHandler`
 * answers, so the same table and route shape work on either store.
 *
 * Chart data is left to the caller: `timelineChart(result.scope, …)` covers
 * the common "counts per bucket by level" case.
 *
 * @example
 * ```ts
 * const handler = createTinybirdHandler({
 *   query: tinybirdQuery({ baseUrl, token: process.env.TINYBIRD_TOKEN! }),
 *   datasource: "logs",
 *   filters: defineFilters(schemaJson),
 *   columnMapping: { date: "timestamp", level: "level", latency: "latency" },
 *   cursorColumn: "date",
 *   tiebreakColumn: "uuid",
 * });
 * const result = await handler.execute(search);
 * ```
 */
export function createTinybirdHandler(config: TinybirdHandlerConfig) {
  const {
    query,
    filters,
    columnMapping,
    cursorColumn,
    tiebreakColumn,
    defaultSize = 40,
    maxSize = 500,
  } = config;
  const { sliderKeys, facetKeys, dateKeys } = deriveKeys(filters);
  const from = identifier(config.datasource);

  const unmapped = filters.specs
    .map((spec) => spec.key)
    .filter((key) => !columnMapping[key]);
  if (unmapped.length > 0) {
    throw new Error(
      `[createTinybirdHandler] These filterable columns are missing from columnMapping:\n` +
        unmapped.map((key) => `  - ${key}`).join("\n"),
    );
  }

  const cursorCol = columnMapping[cursorColumn];
  if (!cursorCol) {
    throw new Error(
      `cursorColumn "${cursorColumn}" not found in columnMapping`,
    );
  }
  const cursorId = identifier(cursorCol).sql;

  let tiebreakId: string | undefined;
  if (tiebreakColumn !== undefined) {
    const column = columnMapping[tiebreakColumn];
    if (!column) {
      throw new Error(
        `tiebreakColumn "${tiebreakColumn}" not found in columnMapping`,
      );
    }
    tiebreakId = identifier(column).sql;
  }

  // Positional aliases, mapped back to schema keys in JavaScript. ClickHouse
  // lets an alias shadow a column of the same name in WHERE and ORDER BY, so
  // `b AS a, c AS b` would filter `b` as `c`. `__dtf_N` names no real column.
  // The facet, count and chart queries use `__dtf_` aliases for the same
  // reason: `count() AS total` would shadow a column named `total`.
  const projected: { key: string; expr: string }[] = [
    ...Object.entries(columnMapping).map(([key, column]) => ({
      key,
      expr: identifier(column).sql,
    })),
    ...Object.entries(config.select ?? {}).map(([key, value]) => ({
      key,
      expr: typeof value === "string" ? identifier(value).sql : value.sql,
    })),
  ];
  const projection = projected
    .map(({ expr }, i) => `${expr} AS __dtf_${i}`)
    .join(", ");
  const toRow = (raw: Record<string, unknown>): Record<string, unknown> => {
    const row: Record<string, unknown> = {};
    projected.forEach(({ key }, i) => {
      row[key] = raw[`__dtf_${i}`];
    });
    return row;
  };

  const specByKey = new Map<string, FilterSpec>(
    filters.specs.map((spec) => [spec.key, spec]),
  );

  async function sliderFacet(
    key: string,
    condition: Sql | undefined,
  ): Promise<FacetMetadataSchema> {
    const col = identifier(columnMapping[key]!).sql;
    const [row] = await query(
      sqlConst(
        `SELECT min(${col}) AS __dtf_min, max(${col}) AS __dtf_max, count() AS __dtf_total FROM ${from.sql}${where(condition).sql}`,
      ),
    );
    const total = toNumber(row?.__dtf_total);
    // ClickHouse's min/max over no rows is the type's default (0), not NULL;
    // over a Nullable column of only NULLs it is NULL.
    const min = row?.__dtf_min;
    const max = row?.__dtf_max;
    return {
      rows: [],
      total,
      min: total > 0 && min != null ? toNumber(min) : undefined,
      max: total > 0 && max != null ? toNumber(max) : undefined,
    };
  }

  async function groupFacet(
    key: string,
    condition: Sql | undefined,
  ): Promise<FacetMetadataSchema> {
    const col = identifier(columnMapping[key]!).sql;
    const value =
      specByKey.get(key)?.kind === "array" ? `arrayJoin(${col})` : col;
    const result = await query(
      sqlConst(
        `SELECT ${value} AS __dtf_value, count() AS __dtf_total FROM ${from.sql}${where(condition).sql} GROUP BY __dtf_value ORDER BY __dtf_total DESC, __dtf_value ASC`,
      ),
    );
    const rows = result.map((r) => ({
      value: r.__dtf_value as string | number | boolean,
      total: toNumber(r.__dtf_total),
    }));
    const total = rows.reduce((sum, r) => sum + r.total, 0);
    const numbers = rows
      .map((r) => r.value)
      .filter((v): v is number => typeof v === "number");
    const numeric = rows.length > 0 && numbers.length === rows.length;
    return {
      rows,
      total,
      min: numeric ? Math.min(...numbers) : undefined,
      max: numeric ? Math.max(...numbers) : undefined,
    };
  }

  return {
    sliderKeys,
    facetKeys,
    dateKeys,

    /**
     * One page of rows plus, unless `meta` is `false`, the facets, counts and
     * range for the whole filtered set. With `meta: false` the facets are
     * empty, both counts are 0 and the range is only an explicit date filter.
     */
    async execute(
      search: Record<string, unknown>,
      options: { meta?: boolean } = {},
    ): Promise<TinybirdHandlerResult> {
      const withMeta = options.meta !== false;
      const size =
        typeof search.size === "number" &&
        Number.isInteger(search.size) &&
        search.size > 0
          ? Math.min(search.size, maxSize)
          : defaultSize;
      // One sort (`field.sort()`) or a list of them (`field.multiSort()`).
      const sorts = toSortList(search.sort);
      const cursor = (search.cursor as Date | number | null) ?? null;
      const direction = search.direction === "prev" ? "prev" : "next";

      // --- Three-pass filtering strategy ---
      const dateConditions = buildConditions(filters, search, columnMapping, {
        only: dateKeys,
      });
      const nonSliderConditions = buildConditions(
        filters,
        search,
        columnMapping,
        { exclude: [...sliderKeys, ...dateKeys] },
      );
      const sliderConditions = buildConditions(filters, search, columnMapping, {
        only: sliderKeys,
      });
      const pass2Where = and([...dateConditions, ...nonSliderConditions]);
      const allConditions = [
        ...dateConditions,
        ...nonSliderConditions,
        ...sliderConditions,
      ];
      const allWhere = and(allConditions);

      let explicitRange: { from: Date; to: Date } | null = null;
      for (const op of filters.plan(search, { only: dateKeys })) {
        if (op.op === "dateRange") {
          explicitRange = { from: op.from, to: op.to };
          break;
        }
      }

      // Counts and the discovered range in one scan: `countIf` / `minIf`
      // read the datasource once instead of three times. Skipped with
      // `meta: false`, which pagination and live polls ask for: the client
      // keeps the meta from the first page.
      const otherKeys = facetKeys.filter((k) => !sliderKeys.includes(k));
      const filtered = allWhere?.sql ?? "1";
      const metaQuery = withMeta
        ? Promise.all([
            query(
              sqlConst(
                `SELECT count() AS __dtf_total, countIf(${filtered}) AS __dtf_filtered, minIf(${cursorId}, ${filtered}) AS __dtf_lo, maxIf(${cursorId}, ${filtered}) AS __dtf_hi FROM ${from.sql}`,
              ),
            ),
            Promise.all(sliderKeys.map((k) => sliderFacet(k, pass2Where))),
            Promise.all(otherKeys.map((k) => groupFacet(k, allWhere))),
          ])
        : null;

      // --- Sort + cursor pagination ---
      const at =
        cursor instanceof Date
          ? cursor
          : cursor != null
            ? new Date(cursor)
            : new Date();
      const cursorCondition = sqlConst(
        `${cursorId} ${direction === "prev" ? ">" : "<"} ${dateLiteral(at).sql}`,
      );
      const order = direction === "prev" ? "ASC" : "DESC";
      const orderParts = [`${cursorId} ${order}`];
      for (const sort of sorts) {
        // Own keys only: `sort.id` comes from the URL, and `constructor` must
        // not resolve to Object.prototype's.
        const sortColumn = Object.hasOwn(columnMapping, sort.id)
          ? columnMapping[sort.id]
          : undefined;
        if (!sortColumn) continue;
        // A prev page is fetched backwards and reversed, so its sort is
        // flipped too, like the cursor and the tiebreak.
        const desc = sort.desc !== (direction === "prev");
        orderParts.push(
          `${identifier(sortColumn).sql} ${desc ? "DESC" : "ASC"}`,
        );
      }
      if (tiebreakId) orderParts.push(`${tiebreakId} ${order}`);
      const orderBy = ` ORDER BY ${orderParts.join(", ")}`;

      const dataConditions = [...allConditions, cursorCondition];
      const dataWhere = where(and(dataConditions));

      // One extra row reveals whether the page boundary splits a group of
      // rows sharing the same cursor value.
      const [rawRows, metaRows] = await Promise.all([
        query(
          sqlConst(
            `SELECT ${projection} FROM ${from.sql}${dataWhere.sql}${orderBy} LIMIT ${size + 1}`,
          ),
        ),
        metaQuery,
      ]);
      const rows = rawRows.map(toRow);

      const facets: Record<string, FacetMetadataSchema> = {};
      let totalRowCount = 0;
      let filterRowCount = 0;
      let range = explicitRange;
      if (metaRows) {
        const [countsRows, sliderFacets, otherFacets] = metaRows;
        const counts = countsRows[0] ?? {};
        totalRowCount = toNumber(counts.__dtf_total);
        filterRowCount = toNumber(counts.__dtf_filtered);
        // `minIf` over no rows is the epoch, not NULL: only trust it when the
        // filtered set is non-empty.
        const lo = toDate(counts.__dtf_lo);
        const hi = toDate(counts.__dtf_hi);
        if (!range && filterRowCount > 0 && lo && hi) {
          range = { from: lo, to: hi };
        }
        sliderKeys.forEach((k, i) => (facets[k] = sliderFacets[i]!));
        otherKeys.forEach((k, i) => (facets[k] = otherFacets[i]!));
      }

      let page = rows;
      const overflow = rows.length > size ? rows[size] : undefined;
      const boundary = overflow ? cursorValue(overflow[cursorColumn]) : null;

      if (boundary !== null) {
        // The next page is fetched with a strict `<` / `>`, so a tied group
        // split here would lose its tail: end the page before the group.
        page = rows.slice(0, size);
        while (
          page.length > 0 &&
          cursorValue(page[page.length - 1]![cursorColumn]) === boundary
        ) {
          page.pop();
        }

        // One cursor value spans the whole page: return the entire group,
        // overflowing `size`, since that is the only way forward.
        if (page.length === 0) {
          const group = sqlConst(
            `${cursorId} = ${dateLiteral(new Date(boundary)).sql}`,
          );
          page = (
            await query(
              sqlConst(
                `SELECT ${projection} FROM ${from.sql}${where(and([...dataConditions, group])).sql}${orderBy}`,
              ),
            )
          ).map(toRow);
        }
      }

      if (direction === "prev") page.reverse();

      const lastRow = page[page.length - 1];
      const firstRow = page[0];
      const nextCursor = lastRow ? cursorValue(lastRow[cursorColumn]) : null;
      // An empty page keeps the cursor it was asked from rather than jumping
      // to now. Tinybird makes an appended row queryable a moment after its
      // timestamp, so a live poll that moved its cursor to the clock would
      // skip every row still in flight when it ran.
      const prevCursor = firstRow
        ? cursorValue(firstRow[cursorColumn])
        : at.getTime();

      return {
        data: page,
        facets,
        totalRowCount,
        filterRowCount,
        nextCursor,
        prevCursor,
        scope: {
          query,
          from,
          columns: columnMapping,
          where: allWhere,
          whereWithoutSliders: pass2Where,
          range,
          bucketMs: evaluateIntervalMs(
            range ? range.to.getTime() - range.from.getTime() : 0,
          ),
          cursorColumn: cursorCol,
        },
      };
    },
  };
}

/** Rows counted per time bucket, one count per group value. */
export type TimelineBucket = { timestamp: number; [group: string]: number };

/**
 * Counts per `scope.bucketMs` bucket over the handler's filtered set, split
 * by one column — the data behind the timeline chart.
 *
 * Buckets are aligned to the epoch in UTC. Only buckets with rows are
 * returned, as with the Drizzle example. Every bucket carries a count for
 * every value in `values` (0 when absent), plus any other value it saw.
 *
 * `timestamp` is the bucket's own key in the chart's data shape, so rows
 * whose group value is literally `"timestamp"` cannot be charted and are left
 * out of the counts.
 */
export async function timelineChart(
  scope: TinybirdQueryScope,
  options: {
    /** Schema key to split counts by, e.g. `"level"`. */
    groupBy: string;
    /** Values that always get a count, so the chart's series stay stable. */
    values?: readonly string[];
    /** Schema key of the time column. Defaults to the cursor column. */
    timeColumn?: string;
  },
): Promise<TimelineBucket[]> {
  if (!scope.range) return [];
  const groupColumn = scope.columns[options.groupBy];
  if (!groupColumn) {
    throw new Error(`groupBy "${options.groupBy}" not found in columnMapping`);
  }
  const timeColumn = options.timeColumn
    ? scope.columns[options.timeColumn]
    : scope.cursorColumn;
  if (!timeColumn) {
    throw new Error(
      `timeColumn "${options.timeColumn}" not found in columnMapping`,
    );
  }
  const seconds = Math.max(1, Math.floor(scope.bucketMs / 1000));
  const time = identifier(timeColumn).sql;
  const group = identifier(groupColumn).sql;
  const rows = await scope.query(
    sqlConst(
      `SELECT toUnixTimestamp(toStartOfInterval(${time}, toIntervalSecond(${literal(seconds).sql}), 'UTC')) * 1000 AS __dtf_bucket, toString(${group}) AS __dtf_value, count() AS __dtf_total FROM ${scope.from.sql}${where(scope.where).sql} GROUP BY __dtf_bucket, __dtf_value ORDER BY __dtf_bucket ASC`,
    ),
  );

  const buckets = new Map<number, TimelineBucket>();
  for (const row of rows) {
    const timestamp = toNumber(row.__dtf_bucket);
    let bucket = buckets.get(timestamp);
    if (!bucket) {
      bucket = { timestamp };
      for (const value of options.values ?? []) bucket[value] = 0;
      buckets.set(timestamp, bucket);
    }
    const value = String(row.__dtf_value);
    // A group literally named "timestamp" would overwrite the bucket's time.
    if (value === "timestamp") continue;
    // `Object.hasOwn`: a group named `constructor` must start at 0, not
    // at the inherited `Object.prototype.constructor`.
    const previous = Object.hasOwn(bucket, value) ? Number(bucket[value]) : 0;
    bucket[value] = previous + toNumber(row.__dtf_total);
  }
  return [...buckets.values()];
}
