import type { InfiniteQueryResponse } from "@dtf/registry/lib/data-table";
import SuperJSON from "superjson";
import type { ColumnSchema } from "../../table-schema";
import { getDb } from "../db";
import { createLogsHandler, timelineChart } from "../handler";
import { searchParamsCache } from "../schema";

export const dynamic = "force-dynamic";

let handler: ReturnType<typeof createLogsHandler> | undefined;

export async function GET(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const search = searchParamsCache.parse(Object.fromEntries(url.searchParams));

  try {
    handler ??= createLogsHandler(getDb());
    const result = await handler.execute(search as Record<string, unknown>);
    // Pagination and live polls send `_meta=false`: the client keeps the
    // chart from the first page, so skip its GROUP BY.
    const chartData =
      url.searchParams.get("_meta") === "false"
        ? []
        : await timelineChart(result.scope);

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
    // The error can quote SQL or the connection string: log it, never send it.
    console.error("[example/postgres] GET failed:", error);
    return Response.json({ error: "Failed to fetch logs" }, { status: 500 });
  }
}
