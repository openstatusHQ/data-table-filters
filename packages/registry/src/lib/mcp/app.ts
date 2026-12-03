import { REQUEST_PARAMS } from "@dtf/registry/lib/data-table/contract";
import {
  serializeState,
  type SchemaDefinition,
} from "@dtf/registry/lib/store/schema";

/**
 * MCP Apps: the table rendered inside the agent's chat.
 *
 * A host that supports MCP Apps (https://modelcontextprotocol.io/extensions/apps)
 * reads `query_table`'s UI resource, renders it in a sandboxed iframe, and
 * hands it each `query_table` result. The view then pages and filters on its
 * own through two tools only it can call: `table_manifest` and `table_page`.
 * The iframe has no network access, so every request goes back through this
 * server, which is also where the upstream credentials stay.
 *
 * Hosts without MCP Apps ignore all of this and show the text result.
 */

/** The resource the host renders. One table per MCP route. */
export const TABLE_VIEW_URI = "ui://data-table/table.html";

/** The MIME type MCP Apps hosts render. */
export const MCP_APP_MIME_TYPE = "text/html;profile=mcp-app";

export const TABLE_MANIFEST_TOOL = "table_manifest";
export const TABLE_PAGE_TOOL = "table_page";

/** What the view needs from the server. */
export interface TableMCPApp {
  /**
   * The view: one self-contained HTML document. The `data-table-mcp-app`
   * block ships it as `TABLE_VIEW_HTML`.
   */
  html: string;
}

/** `_meta` for a tool whose results the view renders. */
export function viewToolMeta(): Record<string, unknown> {
  return {
    ui: { resourceUri: TABLE_VIEW_URI },
    // The key hosts read before `ui.resourceUri` existed.
    "ui/resourceUri": TABLE_VIEW_URI,
  };
}

/** `_meta` for a tool only the view calls. */
export function appOnlyToolMeta(): Record<string, unknown> {
  return { ui: { visibility: ["app"] } };
}

const MAX_SEARCH_LENGTH = 4096;

/** A page request the view sent that cannot be forwarded. */
export class TablePageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TablePageError";
  }
}

/**
 * The query string the view asked for, reduced to what the upstream list
 * endpoint is meant to read: the table's own columns and the request
 * parameters of the list contract. Anything else is dropped, so the view can
 * only ask for what `query_table` could. The upstream request carries the
 * server's credentials, and an endpoint may read other parameters (a tenant,
 * a debug flag) that no caller should set.
 */
export function pageSearchParams(
  search: string,
  schema: SchemaDefinition,
): URLSearchParams {
  if (search.length > MAX_SEARCH_LENGTH) {
    throw new TablePageError("The page request is too long.");
  }
  const raw = search.startsWith("?") ? search.slice(1) : search;
  const allowed = new Set<string>([
    ...Object.keys(schema),
    ...Object.values(REQUEST_PARAMS),
  ]);
  const params = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(raw)) {
    if (allowed.has(key)) params.set(key, value);
  }
  return params;
}

/** `dataUrl` with `params` added, keeping any query the URL already has. */
export function pageUrl(dataUrl: string, params: URLSearchParams): string {
  const query = params.toString();
  if (!query) return dataUrl;
  return `${dataUrl}${dataUrl.includes("?") ? "&" : "?"}${query}`;
}

/**
 * The query string the view starts from: what the agent asked for, in the
 * table's own URL encoding. Paging is left out: the view loads its own first
 * page at its own size.
 */
export function viewSearch(
  schema: SchemaDefinition,
  filters: Record<string, unknown>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(serializeState(schema, filters))) {
    if (
      key === REQUEST_PARAMS.cursor ||
      key === REQUEST_PARAMS.direction ||
      key === REQUEST_PARAMS.size
    ) {
      continue;
    }
    if (value) params.set(key, value);
  }
  const query = params.toString();
  return query ? `?${query}` : "";
}

export const TABLE_MANIFEST_DESCRIPTION =
  "Used by the table view to draw its columns and filters. Agents: use query_table.";

export const TABLE_PAGE_DESCRIPTION =
  "Used by the table view to load a page of rows. Agents: use query_table.";
