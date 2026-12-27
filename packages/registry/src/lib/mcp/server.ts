import type { SchemaDefinition } from "@dtf/registry/lib/store/schema";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { deserializeFilters } from "./deserialize";
import { schemaToZod } from "./schema-to-zod";
import {
  COLUMNS_DESCRIPTION,
  facetLimitZod,
  limitFacets,
  MISSING_COLUMNS_DESCRIPTION,
  pickColumns,
} from "./shape";
import type { GetDataResult, TableMCPConfig } from "./types";
import {
  buildViewUrl,
  filtersToToolInput,
  mergeViewFilters,
  parseViewUrlOption,
  VIEW_DESCRIPTION,
  VIEW_PARAM_DESCRIPTION,
  ViewLinkError,
} from "./view";

function createServer<T extends SchemaDefinition, R = Record<string, unknown>>(
  config: TableMCPConfig<T, R>,
  filtersSchema: z.ZodObject<z.ZodRawShape>,
  viewBase: URL | undefined,
) {
  const server = new McpServer({
    name: config.name ?? "data-table",
    version: "1.0.0",
  });

  server.tool(
    "query_table",
    viewBase ? `${config.description} ${VIEW_DESCRIPTION}` : config.description,
    {
      filters: filtersSchema.optional(),
      format: z.enum(["json", "metadata"]).default("json"),
      columns: z
        .array(z.string())
        .optional()
        .describe(`${COLUMNS_DESCRIPTION} ${MISSING_COLUMNS_DESCRIPTION}`),
      facetLimit: facetLimitZod,
      // Only offered when there is a page to link to.
      ...(viewBase
        ? { view: z.string().optional().describe(VIEW_PARAM_DESCRIPTION) }
        : {}),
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
                config.schema,
                filtersSchema,
              )
            : args.filters;
        const filters = rawFilters
          ? deserializeFilters(config.schema, rawFilters)
          : {};

        const result = await config.getData({
          filters: filters as Parameters<typeof config.getData>[0]["filters"],
        });

        const shared = viewBase
          ? {
              viewUrl: buildViewUrl(viewBase, config.schema, filters),
              // The filters that ran: the link's, with the call's `filters`
              // laid over them.
              ...(view !== undefined
                ? { filters: filtersToToolInput(config.schema, filters) }
                : {}),
            }
          : {};
        const output =
          format === "metadata"
            ? {
                total: result.total,
                facets: limitFacets(result.facets, args.facetLimit),
                ...shared,
              }
            : jsonOutput(result, args.columns, shared);

        return {
          content: [{ type: "text" as const, text: JSON.stringify(output) }],
        };
      } catch (e) {
        return {
          content: [
            {
              type: "text" as const,
              text:
                e instanceof ViewLinkError
                  ? e.message
                  : `getData failed: ${e instanceof Error ? e.message : String(e)}`,
            },
          ],
          isError: true,
        };
      }
    },
  );

  return server;
}

/** The `json` result: the rows, cut to the columns the call named. */
function jsonOutput<R>(
  result: GetDataResult<R>,
  columns: readonly string[] | undefined,
  shared: Record<string, unknown>,
) {
  const { rows, missing } = pickColumns(result.rows, columns);
  return {
    rows,
    total: result.total,
    // Only when the data source says how to page.
    ...(result.nextCursor !== undefined
      ? { nextCursor: result.nextCursor }
      : {}),
    // Not an error: the rows cannot tell a misspelt column from one that is
    // empty on this page.
    ...(missing
      ? {
          missingColumns: missing.columns,
          availableColumns: missing.available,
        }
      : {}),
    ...shared,
  };
}

export function createTableMCPHandler<
  T extends SchemaDefinition,
  R = Record<string, unknown>,
>(config: TableMCPConfig<T, R>) {
  const filtersSchema = schemaToZod(config.schema, {
    sortable: config.sortable,
  });
  // Checked here so a bad option fails at startup, not on the first call.
  const viewBase =
    config.viewUrl !== undefined
      ? parseViewUrlOption(config.viewUrl)
      : undefined;

  return function handler(request: Request): Promise<Response> {
    return serveStateless(request, () =>
      createServer(config, filtersSchema, viewBase),
    );
  };
}

/**
 * Answer one Streamable HTTP request with a fresh, stateless server.
 *
 * Shared by every handler in this block so they agree on transport behaviour.
 * A GET opens the standalone SSE stream for server-initiated messages. These
 * handlers have none to send, and they close their server as soon as the
 * response is returned — which would hand the client a stream that is
 * already at EOF, and some clients then reconnect in a loop. The spec's
 * answer for a server that doesn't offer that stream is 405, so routes can
 * keep exporting GET and get a correct reply.
 */
export async function serveStateless(
  request: Request,
  createMcpServer: () => McpServer | Promise<McpServer>,
): Promise<Response> {
  if (request.method === "GET") return methodNotAllowed();

  const server = await createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  await server.connect(transport);
  try {
    return await transport.handleRequest(request);
  } finally {
    await server.close();
  }
}

/** The 405 every handler in this block gives a GET. See {@link serveStateless}. */
export function methodNotAllowed(): Response {
  return new Response(
    JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method Not Allowed: this server has no standalone SSE stream",
      },
      id: null,
    }),
    {
      status: 405,
      headers: {
        "content-type": "application/json",
        allow: "POST, DELETE",
      },
    },
  );
}
