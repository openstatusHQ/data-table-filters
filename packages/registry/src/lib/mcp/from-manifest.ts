import {
  isContractValid,
  REQUEST_PARAMS,
  validateListResponse,
} from "@dtf/registry/lib/data-table/contract";
import {
  coerceRowTimestamps,
  DataTableFetchError,
  timestampKeys,
  transportFetch,
  type ResponseParser,
} from "@dtf/registry/lib/data-table/transport";
import type { FacetMetadataSchema } from "@dtf/registry/lib/data-table/types";
import {
  field,
  stateToSearchString,
  type SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
import { generateFilterSchema } from "@dtf/registry/lib/table-schema/generators/filter-schema";
import {
  fetchTableManifest,
  type TableManifest,
} from "@dtf/registry/lib/table-schema/manifest";
import { deserializeSchema } from "@dtf/registry/lib/table-schema/serialize";
import type { SchemaJSON } from "@dtf/registry/lib/table-schema/types";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import SuperJSON from "superjson";
import { z, type ZodTypeAny } from "zod";
import {
  appOnlyToolMeta,
  MCP_APP_MIME_TYPE,
  pageSearchParams,
  pageUrl,
  TABLE_MANIFEST_DESCRIPTION,
  TABLE_MANIFEST_TOOL,
  TABLE_PAGE_DESCRIPTION,
  TABLE_PAGE_TOOL,
  TABLE_VIEW_URI,
  TablePageError,
  viewResourceMeta,
  viewSearch,
  viewToolMeta,
} from "./app";
import { deserializeFilters } from "./deserialize";
import { schemaToZod, sortableColumns, sortListZod } from "./schema-to-zod";
import { methodNotAllowed, serveStateless } from "./server";
import {
  COLUMNS_DESCRIPTION,
  facetLimitZod,
  limitFacets,
  pickColumns,
} from "./shape";
import type { TableMCPManifestConfig } from "./types";
import {
  buildViewUrl,
  filtersToToolInput,
  mergeViewFilters,
  parseViewUrlOption,
  VIEW_DESCRIPTION,
  VIEW_PARAM_DESCRIPTION,
  ViewLinkError,
} from "./view";

/**
 * An MCP endpoint for a table described by a manifest URL.
 *
 * The manifest is fetched server-side, the `query_table` tool is derived from
 * its schema, and each tool call becomes one `GET` against the data URL using
 * the same query encoding the table itself sends. The upstream `headers` are
 * only ever handed to `fetch`: no message this module produces is built from
 * them, from a request, or from an upstream response body.
 */

type Row = Record<string, unknown>;
type ListPayload = {
  data: Row[];
  meta: {
    totalRowCount?: number;
    filterRowCount?: number;
    facets?: Record<string, FacetMetadataSchema>;
  };
  nextCursor?: string | number | null;
};

const DEFAULT_MANIFEST_TTL_MS = 5 * 60 * 1000;

/** A failure whose message is safe to show an agent verbatim. */
export class UpstreamError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "UpstreamError";
    if (status !== undefined) this.status = status;
  }
}

function isAuthStatus(status: number | undefined): boolean {
  return status === 401 || status === 403;
}

function authError(which: "manifest" | "data", status: number): UpstreamError {
  return new UpstreamError(
    `The upstream ${which} endpoint rejected the credentials (HTTP ${status}). Check the headers configured for this MCP server.`,
    status,
  );
}

/**
 * `https://x/orders/schema` → `https://x/orders`. Same rule as
 * `defaultDataEndpoint`, applied to the path only: a query string is kept
 * (it may select a tenant) and a fragment, which `fetch` never sends, is
 * dropped.
 */
export function defaultDataUrl(manifestUrl: string): string {
  let url: URL;
  let relative = false;
  try {
    url = new URL(manifestUrl);
  } catch {
    url = new URL(manifestUrl, "http://relative.invalid");
    relative = true;
  }
  url.pathname = url.pathname.replace(/\/schema\/?$/, "") || "/";
  url.hash = "";
  return relative ? `${url.pathname}${url.search}` : url.href;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Drop filters on columns whose key is a reserved request parameter — the same
 * rule as `withoutReservedFilters` in `data-table-remote`, repeated here
 * because that one lives in a client component.
 */
function withoutReservedFilters(schema: SchemaJSON): SchemaJSON {
  const reserved = new Set<string>(Object.values(REQUEST_PARAMS));
  return {
    ...schema,
    columns: schema.columns.map((column) =>
      column.filter && reserved.has(column.key)
        ? { ...column, filter: null }
        : column,
    ),
  };
}

/**
 * Turn whatever the list endpoint sent into the payload. Accepts a
 * `SuperJSON.stringify` string, a `SuperJSON.serialize` envelope, or plain
 * JSON, then revives timestamp columns from the schema.
 */
export function reviveListPayload(
  body: unknown,
  timestamps: string[],
): unknown {
  let payload: unknown = body;
  if (typeof body === "string") {
    payload = SuperJSON.parse(body);
  } else if (isRecord(body) && "json" in body && !("data" in body)) {
    payload = SuperJSON.deserialize(
      body as unknown as Parameters<typeof SuperJSON.deserialize>[0],
    );
  }
  if (isRecord(payload) && Array.isArray(payload.data)) {
    for (const row of payload.data) coerceRowTimestamps(row, timestamps);
  }
  return payload;
}

/** What the tool is built from, derived once per manifest. */
export type ManifestTool = {
  manifest: TableManifest;
  /** Filter state → query string. Filter columns plus `sort`, `size`, `cursor`. */
  filterSchema: SchemaDefinition;
  filtersZod: z.ZodObject<Record<string, ZodTypeAny>>;
  formats: [string, ...string[]];
  description: string;
};

export function deriveManifestTool(
  manifest: TableManifest,
  description?: string,
  options: { sharedViews?: boolean } = {},
): ManifestTool {
  const definition = deserializeSchema(withoutReservedFilters(manifest.schema));
  // Filter operators only when the endpoint declares them: the tool's input
  // then takes `{ operator, value }`, written to the query as a prefix.
  // Several sorts only when the endpoint declares `multiSort`: one that reads
  // a single sort would take `a.desc,b.asc` for one unknown column.
  const multiSort = manifest.capabilities.multiSort === true;
  const filterSchema = generateFilterSchema(
    definition,
    {
      sort: multiSort ? field.multiSort() : field.sort(),
      size: field.number(),
      cursor: field.string(),
    },
    { operators: manifest.capabilities.filterOperators ?? [] },
  ).definition;

  const filtersZod = schemaToZod(filterSchema);
  const shape = { ...filtersZod.shape };
  // Only columns the manifest marks sortable; no sort at all when there are none.
  const sortable = manifest.schema.columns
    .filter((column) => column.sortable)
    .map((column) => column.key);
  if (sortable.length > 0) {
    const sort = z.object({
      id: z.enum(sortable as [string, ...string[]], {
        error: sortableColumns(sortable),
      }),
      desc: z.boolean(),
    });
    shape.sort = multiSort ? sortListZod(sort, sortable) : sort.optional();
  } else {
    delete shape.sort;
  }
  shape.size = z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Rows to return");
  // The list contract allows a string or a number; a numeric `nextCursor`
  // must be accepted back as-is.
  shape.cursor = z
    .union([z.string(), z.number()])
    .optional()
    .describe(
      "Pass `nextCursor` from the previous result to get the next page",
    );

  const { capabilities } = manifest;
  const formats: [string, ...string[]] = capabilities.facets
    ? ["json", "metadata"]
    : ["json"];

  const filterable = Object.keys(filtersZod.shape).filter(
    (key) => key !== "sort" && key !== "size" && key !== "cursor",
  );
  const notes = [
    description ?? "Query rows from this table.",
    filterable.length ? `Filterable columns: ${filterable.join(", ")}.` : "",
    "Sliders and time ranges take [min, max]; time values are Unix ms.",
    "Results include `nextCursor` for paging.",
    capabilities.facets
      ? 'Use format "metadata" for per-column facet counts.'
      : "",
    options.sharedViews ? VIEW_DESCRIPTION : "",
  ];

  return {
    manifest,
    filterSchema,
    filtersZod: z.object(shape),
    formats,
    description: notes.filter(Boolean).join(" "),
  };
}

function pickFacets(
  manifest: TableManifest,
  facets: Record<string, FacetMetadataSchema> | undefined,
): Record<string, FacetMetadataSchema> {
  if (!facets) return {};
  const allowed = manifest.capabilities.facetedColumns;
  if (!allowed) return facets;
  return Object.fromEntries(
    Object.entries(facets).filter(([key]) => allowed.includes(key)),
  );
}

async function resolveHeaders(
  headers: TableMCPManifestConfig["headers"],
): Promise<Headers> {
  const init = typeof headers === "function" ? await headers() : headers;
  const resolved = new Headers(init);
  if (!resolved.has("accept")) resolved.set("accept", "application/json");
  return resolved;
}

export function createTableMCPHandlerFromManifest(
  config: TableMCPManifestConfig,
) {
  const doFetch = config.fetch ?? fetch;
  const ttl = config.manifestTtlMs ?? DEFAULT_MANIFEST_TTL_MS;
  const dataUrl = config.dataUrl ?? defaultDataUrl(config.manifestUrl);
  // Checked here so a bad option fails at startup, not on the first call.
  const viewBase =
    config.viewUrl !== undefined
      ? parseViewUrlOption(config.viewUrl)
      : undefined;

  let cached: { tool: ManifestTool; expiresAt: number } | undefined;
  let inFlight: Promise<ManifestTool> | undefined;

  async function loadTool(): Promise<ManifestTool> {
    let status: number | undefined;
    const recordingFetch: typeof fetch = async (input, init) => {
      const response = await doFetch(input, init);
      status = response.status;
      return response;
    };

    let manifest: TableManifest;
    try {
      manifest = await fetchTableManifest(config.manifestUrl, {
        headers: await resolveHeaders(config.headers),
        fetch: recordingFetch,
        ...(config.onWarning ? { onWarning: config.onWarning } : {}),
      });
    } catch (cause) {
      if (status !== undefined && isAuthStatus(status)) {
        throw authError("manifest", status);
      }
      if (status !== undefined && (status < 200 || status >= 300)) {
        throw new UpstreamError(
          `The upstream manifest endpoint answered HTTP ${status}.`,
          status,
        );
      }
      if (status === undefined) {
        throw new UpstreamError(
          "Could not reach the upstream manifest endpoint.",
        );
      }
      // The response arrived but was not a usable manifest (not JSON, or not
      // a valid manifest). The parser's message is not passed on: the
      // non-JSON one embeds the manifest URL.
      throw new UpstreamError(
        "The upstream manifest is not usable: the endpoint did not answer with a valid table manifest.",
      );
    }
    return deriveManifestTool(manifest, config.description, {
      sharedViews: viewBase !== undefined,
    });
  }

  async function getTool(): Promise<ManifestTool> {
    const now = Date.now();
    if (cached && cached.expiresAt > now) return cached.tool;
    inFlight ??= loadTool()
      .then((tool) => {
        if (ttl > 0) cached = { tool, expiresAt: Date.now() + ttl };
        return tool;
      })
      .finally(() => {
        inFlight = undefined;
      });
    return inFlight;
  }

  async function fetchRows(
    tool: ManifestTool,
    asked: Record<string, unknown>,
  ): Promise<ListPayload> {
    const filters = { ...asked };
    // The endpoint's declared defaults, for whatever the call left out — the
    // same request the table itself sends on first load.
    const { defaults } = tool.manifest;
    if (defaults?.sort && filters.sort === undefined) {
      // A multi-sort field holds a list.
      filters.sort =
        tool.filterSchema.sort?._config.type === "multiSort"
          ? [defaults.sort]
          : defaults.sort;
    }
    if (defaults?.size !== undefined && filters.size === undefined) {
      filters.size = defaults.size;
    }
    const query = stateToSearchString(tool.filterSchema, filters);
    const url = pageUrl(dataUrl, new URLSearchParams(query));

    const timestamps = timestampKeys(tool.manifest.schema);
    const parseResponse: ResponseParser<Row[], unknown> = async (response) =>
      reviveListPayload(await response.json(), timestamps) as Awaited<
        ReturnType<ResponseParser<Row[], unknown>>
      >;

    let payload: unknown;
    try {
      payload = await transportFetch<Row[], unknown>(url, {
        headers: await resolveHeaders(config.headers),
        fetch: doFetch,
        parseResponse,
      });
    } catch (cause) {
      // Rebuilt rather than passed on: the transport's message carries the URL
      // and its error the response body, either of which may echo a secret.
      if (cause instanceof DataTableFetchError) {
        if (isAuthStatus(cause.status)) throw authError("data", cause.status);
        if (cause.status >= 200 && cause.status < 300) {
          throw new UpstreamError(
            "The upstream data endpoint did not answer with JSON.",
            cause.status,
          );
        }
        throw new UpstreamError(
          `The upstream data endpoint answered HTTP ${cause.status}.`,
          cause.status,
        );
      }
      throw new UpstreamError("Could not reach the upstream data endpoint.");
    }

    const issues = validateListResponse(payload, {
      capabilities: tool.manifest.capabilities,
    });
    if (!isContractValid(issues)) {
      // Fixed text: an issue's path is built from upstream keys (a facet's
      // column, for one), so it is not safe to pass on. The conformance CLI
      // reports the details.
      throw new UpstreamError(
        "The upstream data endpoint's response does not follow the list contract.",
      );
    }
    return payload as ListPayload;
  }

  /**
   * One page for the view, passed through as the upstream sent it: the view
   * reads it with the same parser a browser table would. Only the status is
   * kept from a failed response, never its body.
   */
  async function fetchPage(
    tool: ManifestTool,
    search: string,
  ): Promise<{ status: number; body?: string }> {
    const sortable = tool.manifest.schema.columns
      .filter((column) => column.sortable)
      .map((column) => column.key);
    const url = pageUrl(
      dataUrl,
      pageSearchParams(search, tool.filterSchema, { sortable }),
    );
    let response: Response;
    try {
      response = await doFetch(url, {
        headers: await resolveHeaders(config.headers),
      });
    } catch {
      throw new UpstreamError("Could not reach the upstream data endpoint.");
    }
    if (!response.ok) return { status: response.status };
    return { status: response.status, body: await response.text() };
  }

  function registerApp(server: McpServer, tool: ManifestTool, html: string) {
    server.registerResource(
      "table-view",
      TABLE_VIEW_URI,
      { mimeType: MCP_APP_MIME_TYPE, description: "The table, drawn in chat." },
      async () => ({
        contents: [
          {
            uri: TABLE_VIEW_URI,
            mimeType: MCP_APP_MIME_TYPE,
            text: html,
            _meta: viewResourceMeta(),
          },
        ],
      }),
    );

    server.registerTool(
      TABLE_MANIFEST_TOOL,
      {
        description: TABLE_MANIFEST_DESCRIPTION,
        inputSchema: {},
        _meta: appOnlyToolMeta(),
      },
      async () => ({
        content: [{ type: "text" as const, text: "The table manifest." }],
        structuredContent: { manifest: tool.manifest },
      }),
    );

    server.registerTool(
      TABLE_PAGE_TOOL,
      {
        description: TABLE_PAGE_DESCRIPTION,
        inputSchema: {
          search: z
            .string()
            .describe("The list request's query string, e.g. `?level=error`."),
        },
        _meta: appOnlyToolMeta(),
      },
      async ({ search }) => {
        try {
          const page = await fetchPage(tool, search);
          return {
            content: [{ type: "text" as const, text: `HTTP ${page.status}` }],
            structuredContent: page,
          };
        } catch (e) {
          return {
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof UpstreamError || e instanceof TablePageError
                    ? e.message
                    : "The upstream request failed.",
              },
            ],
            isError: true,
          };
        }
      },
    );
  }

  function buildServer(tool: ManifestTool): McpServer {
    const server = new McpServer({
      name: config.name ?? "data-table",
      version: "1.0.0",
    });
    const { capabilities } = tool.manifest;
    const columnKeys = tool.manifest.schema.columns.map((column) => column.key);

    server.registerTool(
      "query_table",
      {
        description: tool.description,
        inputSchema: {
          filters: tool.filtersZod.optional(),
          format: z.enum(tool.formats).default("json"),
          ...(columnKeys.length > 0
            ? {
                columns: z
                  .array(
                    z.enum(columnKeys as [string, ...string[]], {
                      error: `Columns: ${columnKeys.join(", ")}`,
                    }),
                  )
                  .optional()
                  .describe(COLUMNS_DESCRIPTION),
              }
            : {}),
          // Only where there are facets to cut.
          ...(capabilities.facets ? { facetLimit: facetLimitZod } : {}),
          // Only offered when there is a page to link to.
          ...(viewBase
            ? { view: z.string().optional().describe(VIEW_PARAM_DESCRIPTION) }
            : {}),
        },
        ...(config.app ? { _meta: viewToolMeta() } : {}),
      },
      async (args) => {
        const { format } = args;
        const view = "view" in args ? args.view : undefined;
        try {
          const rawFilters =
            viewBase && view !== undefined
              ? mergeViewFilters(
                  view,
                  args.filters,
                  viewBase,
                  tool.filterSchema,
                  tool.filtersZod,
                )
              : args.filters;
          // What was asked for, before the endpoint's defaults are filled in:
          // the link describes the view, and the page applies its own defaults.
          const asked: Record<string, unknown> = rawFilters
            ? deserializeFilters(tool.filterSchema, rawFilters)
            : {};
          const payload = await fetchRows(tool, asked);
          const shared = viewBase
            ? {
                viewUrl: buildViewUrl(viewBase, tool.filterSchema, asked),
                // The filters that ran: the link's, with the call's `filters`
                // laid over them.
                ...(view !== undefined
                  ? { filters: filtersToToolInput(tool.filterSchema, asked) }
                  : {}),
              }
            : {};
          const meta = payload.meta;
          // Counts the endpoint did not claim are left out rather than
          // reported as a confident zero.
          const counts = {
            ...(capabilities.filterRowCount &&
            typeof meta.filterRowCount === "number"
              ? { total: meta.filterRowCount }
              : {}),
            ...(capabilities.totalRowCount &&
            typeof meta.totalRowCount === "number"
              ? { totalRowCount: meta.totalRowCount }
              : {}),
          };
          const output =
            format === "metadata" && capabilities.facets
              ? {
                  ...counts,
                  facets: limitFacets(
                    pickFacets(tool.manifest, meta.facets),
                    "facetLimit" in args ? args.facetLimit : undefined,
                  ),
                  ...shared,
                }
              : {
                  rows: pickColumns(
                    payload.data,
                    "columns" in args ? args.columns : undefined,
                    columnKeys,
                  ).rows,
                  ...counts,
                  nextCursor: payload.nextCursor ?? null,
                  ...shared,
                };
          return {
            content: [{ type: "text" as const, text: JSON.stringify(output) }],
            // The same result for the view, plus where it starts from.
            ...(config.app
              ? {
                  structuredContent: {
                    ...output,
                    viewSearch: viewSearch(tool.filterSchema, asked),
                  },
                }
              : {}),
          };
        } catch (e) {
          return {
            content: [
              {
                type: "text" as const,
                text:
                  e instanceof UpstreamError || e instanceof ViewLinkError
                    ? e.message
                    : "The upstream request failed.",
              },
            ],
            isError: true,
          };
        }
      },
    );
    if (config.app) registerApp(server, tool, config.app.html);
    return server;
  }

  return async function handler(request: Request): Promise<Response> {
    // Before anything else, including the method check: an unauthorized
    // caller learns nothing about the route.
    if (config.authorize) {
      const verdict = await config.authorize(request);
      if (verdict instanceof Response) return verdict;
      if (verdict !== true) {
        return new Response(JSON.stringify({ error: "Unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
    }

    // Answered before the manifest is loaded: a GET never needs it.
    if (request.method === "GET") return methodNotAllowed();

    let tool: ManifestTool;
    try {
      tool = await getTool();
    } catch (e) {
      return protocolError(
        request,
        e instanceof UpstreamError
          ? e.message
          : "Could not load the upstream table manifest.",
      );
    }
    return serveStateless(request, () => buildServer(tool));
  };
}

/**
 * Without a manifest there is no tool to list, so the failure is a JSON-RPC
 * error on whatever was asked rather than a tool result.
 */
async function protocolError(
  request: Request,
  message: string,
): Promise<Response> {
  let id: string | number | null = null;
  try {
    const body: unknown = await request.clone().json();
    if (
      isRecord(body) &&
      (typeof body.id === "string" || typeof body.id === "number")
    ) {
      id = body.id;
    }
  } catch {
    // Not JSON; answer with a null id.
  }
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", error: { code: -32002, message }, id }),
    { status: 502, headers: { "content-type": "application/json" } },
  );
}
