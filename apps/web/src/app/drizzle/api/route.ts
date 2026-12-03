import { NextRequest } from "next/server";
import { listResponse } from "./list";

export const dynamic = "force-dynamic";

/** `GET /drizzle/api` — one page of logs, with counts, facets and the chart. */
export function GET(req: NextRequest): Promise<Response> {
  return listResponse(req);
}
