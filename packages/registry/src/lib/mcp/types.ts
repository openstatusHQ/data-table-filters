import type { FacetMetadataSchema } from "@dtf/registry/lib/data-table/types";
import type {
  InferSchemaType,
  SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
import type { TableMCPApp } from "./app";

export interface GetDataOptions<T extends SchemaDefinition> {
  filters: Partial<InferSchemaType<T>>;
}

export interface GetDataResult<R = Record<string, unknown>> {
  rows: R[];
  total: number;
  facets?: Record<string, FacetMetadataSchema>;
  /**
   * What the next call passes as its cursor to get the page after this one,
   * or `null` when this is the last page. When set (also to `null`), results
   * carry it as `nextCursor`, so an agent pages without having to know which
   * column the cursor is made from.
   */
  nextCursor?: string | number | null;
}

export interface TableMCPConfig<
  T extends SchemaDefinition,
  R = Record<string, unknown>,
> {
  schema: T;
  getData: (options: GetDataOptions<T>) => Promise<GetDataResult<R>>;
  description: string;
  name?: string;
  /**
   * The columns `sort` may name. The tool then lists them and refuses any
   * other; without it `sort.id` is any string, and a column `getData` does
   * not sort by comes back in the default order with no error.
   */
  sortable?: readonly string[];
  /**
   * The page in your app where people see this table, as an absolute URL
   * (`https://app.example.com/logs`). When set, every result carries a
   * `viewUrl` that opens that page with the same filters, and the tool takes
   * a `view` link back. The page must keep its filter state in the URL (the
   * nuqs adapter does).
   */
  viewUrl?: string;
}

export interface TableMCPManifestConfig {
  /** `GET`s a `TableManifest`, e.g. `https://api.example.com/orders/schema`. */
  manifestUrl: string;
  /** `GET`s rows. Defaults to `manifestUrl` with a trailing `/schema` stripped. */
  dataUrl?: string;
  /**
   * Sent upstream on the manifest and row requests, and nowhere else. A
   * function is called per request, so a key can be read fresh from env or a
   * token refreshed.
   */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  /** Prepended to the generated tool description. */
  description?: string;
  /** MCP server name in `serverInfo`. Defaults to `"data-table"`. */
  name?: string;
  /**
   * The page in your app where people see this table, as an absolute URL
   * (`https://app.example.com/logs`). When set, every result carries a
   * `viewUrl` that opens that page with the same filters, and the tool takes
   * a `view` link back. The page must keep its filter state in the URL (the
   * nuqs adapter does).
   */
  viewUrl?: string;
  /**
   * Render the table inside the chat in hosts that support MCP Apps (Claude
   * among them): pass `tableApp` from the `data-table-mcp-app` block. The view
   * pages and filters through this route, with these `headers`; nothing in
   * the browser talks to the upstream. Hosts without MCP Apps keep getting the
   * text result.
   */
  app?: TableMCPApp;
  /**
   * How long the parsed manifest is kept in module memory. Defaults to five
   * minutes; `0` fetches it on every request.
   */
  manifestTtlMs?: number;
  /** Called with anything the manifest parser dropped. */
  onWarning?: (message: string) => void;
  /**
   * Runs before anything else on every request. Return `true` to proceed,
   * `false` for a 401, or a `Response` to return it as-is (a 403, a redirect).
   *
   * Without it, anyone who can reach the route can read the upstream table
   * with the server's credentials. Require a signed-in user here unless that
   * data is public.
   */
  authorize?: (
    request: Request,
  ) => boolean | Response | Promise<boolean | Response>;
  /** Swappable `fetch`, for tests and runtimes that wrap it. */
  fetch?: typeof fetch;
}
