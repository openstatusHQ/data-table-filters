import { BASE_URL } from "@/lib/metadata/shared-metadata";
import { createTableMCPHandlerFromManifest } from "@dtf/registry/lib/mcp";
import { tableApp } from "@dtf/registry/lib/mcp-app";
import { NextRequest } from "next/server";
import { listResponse } from "../list";
import { GET as schemaRoute } from "../schema/route";

/**
 * `POST /drizzle/api/mcp` — the Postgres logs table over MCP, drawn in the
 * chat by hosts that support MCP Apps.
 *
 * The tool is built from this table's manifest, and every row comes from the
 * list route's own code: `fetch` calls it in-process instead of going out
 * over the network. So the agent, the in-chat table and the page read the
 * same rows, with no second projection to drift.
 *
 * The in-process list skips two things neither the agent nor the in-chat
 * table uses: the chart's GROUP BY, and the row actions (no `_actions` on
 * rows, no `meta.actions`). Besides `query_table`, the route registers only
 * the view's `table_page` and `table_manifest`, never an action tool.
 */
const MANIFEST_URL = `${BASE_URL}/drizzle/api/schema`;

const inProcess: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  if (pathname.endsWith("/schema")) return schemaRoute(request);
  // The list handler reads `nextUrl`, which only a NextRequest carries.
  return listResponse(new NextRequest(request), {
    chart: false,
    actions: false,
  });
};

const handler = createTableMCPHandlerFromManifest({
  name: "data-table-drizzle",
  description:
    "HTTP request logs in Postgres (Drizzle): level, method, host, pathname, latency, status, regions and date.",
  manifestUrl: MANIFEST_URL,
  // Results link to this page with the same filters applied. Always the
  // production site, also from a preview or local run: the demo has one
  // public home, and a link has to open for whoever the agent hands it to.
  viewUrl: `${BASE_URL}/drizzle`,
  app: tableApp,
  fetch: inProcess,
});

export const dynamic = "force-dynamic";

export { handler as POST, handler as GET, handler as DELETE };
