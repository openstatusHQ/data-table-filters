import { BASE_URL } from "@/lib/metadata/shared-metadata";
import { createTableMCPHandlerFromManifest } from "@dtf/registry/lib/mcp";
import { tableApp } from "@dtf/registry/lib/mcp-app";
import { NextRequest } from "next/server";
import { GET as listRoute } from "../route";
import { GET as schemaRoute } from "../schema/route";

/**
 * `POST /headless/api/orders/mcp` — the orders table over MCP, drawn in the
 * chat by hosts that support MCP Apps.
 *
 * The manifest and the rows come from this app's own endpoints, so `fetch`
 * calls their handlers in-process instead of going out over the network.
 * Another app's endpoints are plain URLs and need no `fetch`.
 */
const MANIFEST_URL = `${BASE_URL}/headless/api/orders/schema`;

const inProcess: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  const { pathname } = new URL(request.url);
  if (pathname.endsWith("/schema")) return schemaRoute(request);
  // The list handler reads `nextUrl`, which only a NextRequest carries.
  return listRoute(new NextRequest(request));
};

const handler = createTableMCPHandlerFromManifest({
  name: "orders",
  description: "Orders of a demo shop.",
  manifestUrl: MANIFEST_URL,
  app: tableApp,
  fetch: inProcess,
});

export const dynamic = "force-dynamic";

export { handler as GET, handler as POST, handler as DELETE };
