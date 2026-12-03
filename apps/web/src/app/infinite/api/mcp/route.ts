import {
  getFacetsFromData,
  sortData,
  splitData,
  filters as tableFilters,
} from "@/app/infinite/api/helpers";
import { mock, mockLive } from "@/app/infinite/api/mock";
import { filterSchema } from "@/app/infinite/filter-schema";
import { BASE_URL } from "@/lib/metadata/shared-metadata";
import { createTableMCPHandler } from "@dtf/registry/lib/mcp";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema";

// Derive MCP schema from filterSchema, excluding UI-only fields
const { live, uuid, ...mcpSchema } =
  filterSchema.definition satisfies SchemaDefinition;

const handler = createTableMCPHandler({
  name: "data-table-filters",
  description:
    "Query HTTP request logs with filters for level, method, host, pathname, latency, status, regions, date range, sort, and cursor-based pagination (cursor, size, direction)",
  schema: mcpSchema,
  // Results link to this page with the same filters applied. Always the
  // production site, also from a preview or local run: the demo has one
  // public home, and a link has to open for whoever the agent hands it to.
  viewUrl: `${BASE_URL}/infinite`,
  getData: async ({ filters }) => {
    const totalData = [...mockLive, ...mock];
    const filtered = tableFilters.apply(totalData, filters);
    const sorted = sortData(filtered, filters.sort ?? null);
    const paginated = splitData(sorted, {
      cursor: filters.cursor ?? null,
      size: filters.size ?? 40,
      direction: filters.direction ?? "next",
    });
    const facets = getFacetsFromData(filtered);
    const total = filtered.length;
    const rows = paginated.map((row) => ({
      ...row,
      date: row.date.toISOString(),
    }));
    return { rows, total, facets };
  },
});

export { handler as POST, handler as GET, handler as DELETE };
