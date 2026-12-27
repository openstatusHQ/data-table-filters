import {
  getFacetsFromData,
  sortData,
  splitData,
  filters as tableFilters,
} from "@/app/infinite/api/helpers";
import { mock, mockLive } from "@/app/infinite/api/mock";
import { filterSchema } from "@/app/infinite/filter-schema";
import { tableSchema } from "@/app/infinite/table-schema";
import { BASE_URL } from "@/lib/metadata/shared-metadata";
import { createTableMCPHandler } from "@dtf/registry/lib/mcp";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema";
import { toSortList } from "@dtf/registry/lib/store/schema/field";
import { serializeSchema } from "@dtf/registry/lib/table-schema";

// Derive MCP schema from filterSchema, excluding UI-only fields
const { live, uuid, ...mcpSchema } =
  filterSchema.definition satisfies SchemaDefinition;

// The columns the table itself lets a person sort by: the tool lists them
// and refuses any other, instead of answering in the default order.
const sortable = serializeSchema(tableSchema.definition)
  .columns.filter((column) => column.sortable)
  .map((column) => column.key);

const handler = createTableMCPHandler({
  name: "data-table-filters",
  description:
    "Query HTTP request logs with filters for level, method, host, pathname, latency, status, regions, date range, sort, and pagination (size, cursor). Rows come newest first; pass a result's `nextCursor` back as `cursor` for the next page. A sorted result has no `nextCursor`: ask for as many rows as you need with `size`.",
  schema: mcpSchema,
  sortable,
  // Results link to this page with the same filters applied. Always the
  // production site, also from a preview or local run: the demo has one
  // public home, and a link has to open for whoever the agent hands it to.
  viewUrl: `${BASE_URL}/infinite`,
  getData: async ({ filters }) => {
    const totalData = [...mockLive, ...mock];
    const filtered = tableFilters.apply(totalData, filters);
    const sorted = sortData(filtered, filters.sort ?? null);
    const direction = filters.direction ?? "next";
    const size = filters.size ?? 40;
    const sorts = toSortList(filters.sort);
    const split = splitData(sorted, {
      cursor: filters.cursor ?? null,
      size,
      direction,
    });
    // `splitData` adds every row that shares the last row's date, so a date
    // cursor never splits a tie. Under a sort those rows are scattered through
    // the list and there is no cursor to protect: `size: 2` returned 7 rows.
    const paginated = sorts.length > 0 ? split.slice(0, size) : split;
    // The cursor is a date, so it only pages the default (newest first)
    // order: there the next page starts below the last row's date. Under a
    // sort, or paging backwards, the result carries no `nextCursor` at all:
    // `null` would claim the last page, and a date would page wrongly.
    const last = paginated.at(-1);
    const pageable = sorts.length === 0 && direction === "next";
    const hasMore = !!last && sorted.some((row) => row.date < last.date);
    const nextCursor = pageable
      ? hasMore && last
        ? last.date.getTime()
        : null
      : undefined;
    const facets = getFacetsFromData(filtered);
    const total = filtered.length;
    const rows = paginated.map((row) => ({
      ...row,
      date: row.date.toISOString(),
    }));
    return { rows, total, facets, nextCursor };
  },
});

export { handler as POST, handler as GET, handler as DELETE };
