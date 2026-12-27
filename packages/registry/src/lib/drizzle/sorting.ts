import { toSortList } from "@dtf/registry/lib/store/schema/field";
import { asc, desc, sql, type SQL } from "drizzle-orm";
import type { ColumnMapping, SortDescriptor, SortList } from "./types";

/**
 * Build an ORDER BY clause from a sort descriptor, or from a list of them
 * (`field.multiSort()`): one term per sort, the first being the primary.
 * Returns undefined if no sort is specified or no column is mapped; a sort on
 * an unmapped column is skipped on its own.
 *
 * `direction` is the page being fetched. A `"prev"` page is fetched backwards
 * and reversed by the handler, so every term is flipped for it, like the
 * cursor and the tiebreak around it. Without it the order is as given.
 */
export function buildOrderBy(
  mapping: ColumnMapping,
  sort: SortDescriptor | SortList,
  direction: "prev" | "next" = "next",
): SQL | undefined {
  const terms: SQL[] = [];
  for (const { id, desc: descending } of toSortList(sort)) {
    // Own keys only: `id` comes from the URL, and `constructor` must not
    // resolve to `Object.prototype.constructor`.
    if (!Object.hasOwn(mapping, id)) continue;
    const column = mapping[id];
    if (!column) continue;
    terms.push(
      descending !== (direction === "prev") ? desc(column) : asc(column),
    );
  }
  if (terms.length === 0) return undefined;
  // One sort stays the single term it always was.
  return terms.length === 1 ? terms[0] : sql.join(terms, sql`, `);
}
