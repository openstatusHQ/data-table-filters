import type { InfiniteQueryResponse } from "@dtf/registry/lib/data-table";
import { defineFilters } from "@dtf/registry/lib/filters";
import {
  createTinybirdHandler,
  timelineChart,
  TinybirdError,
} from "@dtf/registry/lib/tinybird";
import SuperJSON from "superjson";
import { LEVELS, tableSchema, type ColumnSchema } from "../../table-schema";
import { searchParamsCache } from "../schema";
import { DATASOURCE, query } from "../tinybird";

export const dynamic = "force-dynamic";

/**
 * The same filters, facets and cursor the in-memory example route computes,
 * answered by Tinybird. Schema keys on the left, ClickHouse columns from
 * `logs.datasource` on the right.
 */
const handler = createTinybirdHandler({
  query,
  datasource: DATASOURCE,
  filters: defineFilters(tableSchema.definition),
  columnMapping: {
    uuid: "uuid",
    date: "date",
    level: "level",
    status: "status",
    method: "method",
    pathname: "pathname",
    region: "region",
    latency: "latency",
    "timing.dns": "timing_dns",
    "timing.connection": "timing_connection",
    "timing.tls": "timing_tls",
    "timing.ttfb": "timing_ttfb",
    "timing.transfer": "timing_transfer",
  },
  cursorColumn: "date",
  tiebreakColumn: "uuid",
});

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const search = searchParamsCache.parse(Object.fromEntries(url.searchParams));

  // Pagination and live polls send `_meta=false`: the client keeps the meta
  // from the first page, so there is no need to recount the datasource.
  const meta = url.searchParams.get("_meta") !== "false";

  try {
    const result = await handler.execute(search as Record<string, unknown>, {
      meta,
    });
    const chartData = meta
      ? await timelineChart(result.scope, { groupBy: "level", values: LEVELS })
      : [];

    const response: InfiniteQueryResponse<ColumnSchema[]> = {
      data: result.data as ColumnSchema[],
      meta: {
        totalRowCount: result.totalRowCount,
        filterRowCount: result.filterRowCount,
        chartData,
        facets: result.facets,
      },
      prevCursor: result.prevCursor,
      nextCursor: result.nextCursor,
    };
    return Response.json(SuperJSON.stringify(response));
  } catch (error) {
    // A TinybirdError never carries the query, so its message can be shown.
    const message =
      error instanceof TinybirdError || error instanceof Error
        ? error.message
        : "Failed to fetch logs";
    console.error("[example/logs] GET failed:", error);
    return Response.json({ error: message }, { status: 500 });
  }
}
