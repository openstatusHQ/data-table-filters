import { REQUEST_PARAMS } from "@dtf/registry/lib/data-table/contract";
import {
  parseState,
  serializeState,
  type SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
import {
  parseSortList,
  parseSortValue,
} from "@dtf/registry/lib/store/schema/field";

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

/**
 * `_meta` for the view resource: it needs no origin at all. Hosts build the
 * iframe's Content-Security-Policy from this, so empty lists mean no
 * requests, no outside scripts, styles or images, and no nested frames,
 * whatever the host's default would have been. The view is one inline
 * document and reaches its data only through the host.
 */
export function viewResourceMeta(): Record<string, unknown> {
  return {
    ui: {
      csp: {
        connectDomains: [],
        resourceDomains: [],
        frameDomains: [],
        baseUriDomains: [],
      },
    },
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
 * The query string the view asked for, rebuilt from what the upstream list
 * endpoint is meant to read. Each column value is parsed with the table's own
 * parser and written back, so a value the table could not have sent is
 * dropped; `sort` must name a sortable column, `size` must be a positive
 * integer and `direction` must be `next` or `prev`. The cursor is passed
 * through as it came: the server sent it, and only the endpoint knows what
 * it means (only the length of the whole request is capped). Anything else
 * is dropped. `uuid` and `live`, which the table never sends, are dropped
 * because `schema` cannot hold them: `deriveManifestTool` removes the
 * filter of any column named after a reserved parameter. The upstream
 * request carries the server's credentials, and an endpoint may read other
 * parameters (a tenant, a debug flag) that no caller should set.
 */
export function pageSearchParams(
  search: string,
  schema: SchemaDefinition,
  options: { sortable: readonly string[] },
): URLSearchParams {
  if (search.length > MAX_SEARCH_LENGTH) {
    throw new TablePageError("The page request is too long.");
  }
  const raw = search.startsWith("?") ? search.slice(1) : search;
  // The last value of a repeated key wins.
  const asked = Object.fromEntries(new URLSearchParams(raw));
  const { cursor, direction, size, sort } = REQUEST_PARAMS;
  const columns = Object.keys(schema).filter(
    (key) => key !== cursor && key !== size && key !== sort,
  );

  const state: Record<string, unknown> = parseState(
    Object.fromEntries(columns.map((key) => [key, schema[key]!])),
    asked,
  );
  if (schema[sort]?._config.type === "multiSort") {
    // A list (the endpoint declares `multiSort`): each entry on its own.
    const sorts = (parseSortList(asked[sort] ?? "") ?? []).filter((entry) =>
      options.sortable.includes(entry.id),
    );
    if (sorts.length > 0) state[sort] = sorts;
  } else {
    // One sort, never split: `a.desc,b.asc` is one column no table has.
    const parsedSort = parseSortValue(asked[sort] ?? "");
    if (parsedSort && options.sortable.includes(parsedSort.id)) {
      state[sort] = parsedSort;
    }
  }

  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(serializeState(schema, state))) {
    params.set(key, value);
  }
  const pageSize = asked[size];
  if (pageSize !== undefined && /^[1-9][0-9]{0,5}$/.test(pageSize)) {
    params.set(size, pageSize);
  }
  if (asked[cursor]) params.set(cursor, asked[cursor]);
  if (asked[direction] === "next" || asked[direction] === "prev") {
    params.set(direction, asked[direction]);
  }
  return params;
}

/**
 * `dataUrl` with `params` added, keeping any query the URL already has. A
 * fragment is dropped: `fetch` never sends one, and a query written after it
 * would be part of the fragment.
 */
export function pageUrl(dataUrl: string, params: URLSearchParams): string {
  const hash = dataUrl.indexOf("#");
  const base = hash === -1 ? dataUrl : dataUrl.slice(0, hash);
  const query = params.toString();
  if (!query) return base;
  return `${base}${base.includes("?") ? "&" : "?"}${query}`;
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
