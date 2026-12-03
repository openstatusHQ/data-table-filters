import type { TableManifest } from "@dtf/registry/lib/table-schema";

/**
 * The view runs in a sandboxed iframe with no network access. Everything it
 * would fetch goes through the MCP server instead, as calls to tools only the
 * view can see. These functions turn those calls back into what the table
 * expects, so `DataTableRemote` runs unchanged.
 */

/** The parts of an MCP `CallToolResult` the view reads. */
export type ToolResult = {
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: unknown;
  isError?: boolean;
};

export type CallTool = (
  name: string,
  args: Record<string, unknown>,
) => Promise<ToolResult>;

// Kept in step with `packages/registry/src/lib/mcp/app.ts`.
export const TABLE_MANIFEST_TOOL = "table_manifest";
export const TABLE_PAGE_TOOL = "table_page";

/** A tool call the server answered with an error. */
export class ToolCallError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolCallError";
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function errorText(result: ToolResult): string {
  const text = result.content?.find((item) => item.type === "text")?.text;
  return text || "The request failed.";
}

/**
 * A `fetch` for the table's transport. Only the query string is sent: the
 * server owns the upstream URL, so the view cannot point it anywhere else.
 * The server answers with the upstream status and body, which become a
 * `Response` for the table's own parser and error handling (a 401 still
 * shows the table's sign-in message).
 */
export function createBridgeFetch(callTool: CallTool): typeof fetch {
  return async (input) => {
    const href =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    const { search } = new URL(href, "http://view.invalid");
    const result = await callTool(TABLE_PAGE_TOOL, { search });
    if (result.isError) throw new ToolCallError(errorText(result));
    const page = record(result.structuredContent);
    const status = typeof page?.status === "number" ? page.status : 502;
    const body = typeof page?.body === "string" ? page.body : null;
    return new Response(body, {
      status,
      headers: { "content-type": "application/json" },
    });
  };
}

/** The manifest the server read from the upstream. */
export async function loadManifest(callTool: CallTool): Promise<TableManifest> {
  const result = await callTool(TABLE_MANIFEST_TOOL, {});
  if (result.isError) throw new ToolCallError(errorText(result));
  const manifest = record(result.structuredContent)?.manifest;
  if (!manifest || typeof manifest !== "object") {
    throw new ToolCallError("The server sent no table manifest.");
  }
  return manifest as TableManifest;
}

/**
 * Where the view starts: the query string of the agent's `query_table` call,
 * or the error text when that call failed.
 */
export function readQueryResult(
  result: ToolResult,
): { search: string } | { error: string } {
  if (result.isError) return { error: errorText(result) };
  const search = record(result.structuredContent)?.viewSearch;
  return { search: typeof search === "string" ? search : "" };
}
