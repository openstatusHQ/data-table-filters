# MCP Server

**Install:** `npx shadcn@latest add @data-table-filters/data-table-mcp`

## Overview

Expose any data-table-filters table as an MCP endpoint. AI agents discover the schema via `tools/list` and query data with filters, cursor-based pagination, and faceted stats via a single `query_table` tool. Stateless, serverless-compatible.

## Library Exports (`@/lib/mcp`)

| Export                                | Purpose                                                      |
| ------------------------------------- | ------------------------------------------------------------ |
| `createTableMCPHandler()`             | Factory — returns a `(Request) => Promise<Response>` handler |
| `createTableMCPHandlerFromManifest()` | Same, with the tool derived from a manifest URL              |
| `TableMCPConfig`                      | Config type for the handler factory                          |
| `TableMCPManifestConfig`              | Config type for the manifest-URL factory                     |
| `GetDataOptions`                      | Input type for the `getData` callback                        |
| `GetDataResult`                       | Return type for the `getData` callback                       |

Internals (not exported): `schemaToZod` (FieldConfig → Zod), `deserializeFilters` (timestamp number → Date).

## Route Setup

The recommended pattern is to derive the MCP schema from your existing `filterSchema`, excluding UI-only fields (`live`, `uuid`) via destructuring. Each table co-locates its MCP route alongside its API route.

### In-Memory Example (Infinite)

```ts
// app/infinite/api/mcp/route.ts
import { createTableMCPHandler } from "@/lib/mcp";
import {
  filterData,
  getFacetsFromData,
  sortData,
  splitData,
} from "@/app/infinite/api/helpers";
import { filterSchema } from "@/app/infinite/filter-schema";
import { mock, mockLive } from "@/app/infinite/api/mock";
import type { SchemaDefinition } from "@/lib/store/schema";

// Derive MCP schema from filterSchema, excluding UI-only fields
const { live, uuid, ...mcpSchema } =
  filterSchema.definition satisfies SchemaDefinition;

const handler = createTableMCPHandler({
  name: "data-table-filters",
  description:
    "Query HTTP request logs with filters for level, method, host, pathname, latency, status, regions, date range, sort, and cursor-based pagination (cursor, size, direction)",
  schema: mcpSchema,
  // The columns `sort` may name; any other is refused instead of ignored.
  sortable: ["date", "latency"],
  getData: async ({ filters }) => {
    const totalData = [...mockLive, ...mock];
    const filtered = filterData(totalData, filters);
    const sorted = sortData(filtered, filters.sort ?? null);
    const paginated = splitData(sorted, {
      cursor: filters.cursor ?? null,
      size: filters.size ?? 40,
      direction: filters.direction ?? "next",
    });
    const facets = getFacetsFromData(filtered);
    const total = filtered.length;
    const rows = paginated.map((row) => ({
      ...row,
      date: row.date.toISOString(),
    }));
    // The cursor is a date: it pages the default order only. Under a sort,
    // leave `nextCursor` out rather than hand out one that pages wrongly.
    const last = paginated.at(-1);
    const hasMore = !!last && sorted.some((row) => row.date < last.date);
    const nextCursor = filters.sort
      ? undefined
      : hasMore && last
        ? last.date.getTime()
        : null;
    return { rows, total, facets, nextCursor };
  },
});

export { handler as POST, handler as GET, handler as DELETE };
```

### Drizzle/Postgres Example

This is `createTableMCPHandler` over Drizzle, with `getData`. The demo's own `src/app/drizzle/api/mcp/route.ts` uses `createTableMCPHandlerFromManifest` with `app: tableApp` and an in-process `fetch` instead (see From a Manifest URL and The Table in the Chat below), so Claude shows the table in the chat.

```ts
// app/logs/api/mcp/route.ts
import { createTableMCPHandler } from "@/lib/mcp";
import { db } from "@/db/drizzle";
import { logs } from "@/db/drizzle/schema";
import { createDrizzleHandler } from "@/lib/drizzle";
import { filterSchema } from "@/app/infinite/filter-schema";
import { columnMapping } from "../../column-mapping";
import { tableSchema } from "../../table-schema";
import type { SchemaDefinition } from "@/lib/store/schema";

const { live, uuid, ...mcpSchema } =
  filterSchema.definition satisfies SchemaDefinition;

const drizzleHandler = createDrizzleHandler({
  db,
  table: logs,
  schema: tableSchema.definition,
  columnMapping,
  cursorColumn: "date",
  defaultSize: 40,
});

const handler = createTableMCPHandler({
  name: "data-table-drizzle",
  description:
    "Query HTTP request logs (Drizzle/Postgres) with filters for level, method, host, pathname, latency, status, regions, date range, sort, and cursor-based pagination (cursor, size, direction)",
  schema: mcpSchema,
  sortable: ["date", "latency"],
  getData: async ({ filters }) => {
    const result = await drizzleHandler.execute(
      filters as Record<string, unknown>,
    );

    type LogRow = typeof logs.$inferSelect;
    const rows = result.data.map((row) => {
      const r = row as LogRow;
      return {
        uuid: r.uuid,
        level: r.level,
        method: r.method,
        host: r.host,
        pathname: r.pathname,
        status: r.status,
        latency: r.latency,
        regions: r.regions,
        date: r.date.toISOString(),
        message: r.message ?? undefined,
        "timing.dns": r.timingDns,
        "timing.connection": r.timingConnection,
        "timing.tls": r.timingTls,
        "timing.ttfb": r.timingTtfb,
        "timing.transfer": r.timingTransfer,
      };
    });

    return {
      rows,
      total: result.filterRowCount,
      facets: result.facets,
      nextCursor: result.nextCursor,
    };
  },
});

export { handler as POST, handler as GET, handler as DELETE };
```

Must export POST, GET, and DELETE for Streamable HTTP spec compliance.

### From a Manifest URL

When an endpoint already serves a table manifest (see the headless reference), skip the TypeScript schema: `createTableMCPHandlerFromManifest` fetches the manifest server-side, derives `query_table` from its columns, and answers calls by `GET`ting the data URL with the wire contract's query encoding. Plain-JSON and SuperJSON responses both work. Installs `data-table-schema` and `data-table-query` as dependencies.

```ts
// app/api/orders-mcp/route.ts
import { createTableMCPHandlerFromManifest } from "@/lib/mcp";

const handler = createTableMCPHandlerFromManifest({
  name: "orders",
  manifestUrl: "https://api.example.com/orders/schema",
  // dataUrl defaults to manifestUrl minus a trailing /schema (path only; query kept)
  headers: () => ({ "x-api-key": process.env.ORDERS_API_KEY ?? "" }),
  authorize: async () => !!(await getSession()), // your own session check
  // manifestTtlMs: 300_000 (default; 0 = no cache)
});

export { handler as POST, handler as GET, handler as DELETE };
```

- **Without `authorize`, the route is open: anyone who can reach it reads the upstream table with the server's credentials.** `authorize: (request) => boolean | Response | Promise<boolean | Response>` runs before anything else; `false` → 401 JSON, a `Response` is returned as-is.
- `headers` (`HeadersInit | (() => HeadersInit | Promise<HeadersInit>)`) go upstream only; never into tool results, errors or logs. Every error message is fixed text plus at most the HTTP status (no URL, header value, upstream body or key from the response). Upstream 401/403 → "The upstream … endpoint rejected the credentials (HTTP <status>). Check the headers configured for this MCP server."
- Capabilities gate the tool: `format: "metadata"` only with `facets` (limited to `facetedColumns`), `total`/`totalRowCount` only when declared, `sort` only over sortable columns. `cursor` takes the previous result's `nextCursor` (string or number); the tool pages forward only and takes no `direction`. The manifest's `defaults.sort` / `defaults.size` are sent when the call omits them.
- A manifest that cannot be loaded is a JSON-RPC error (HTTP 502); it is not cached.

## Config

| Option        | Type                     | Default        | Description                                                      |
| ------------- | ------------------------ | -------------- | ---------------------------------------------------------------- |
| `schema`      | `SchemaDefinition`       | required       | BYOS field definitions                                           |
| `description` | `string`                 | required       | Tool description (shown to agents)                               |
| `getData`     | `(opts) => Promise<...>` | required       | Data source function                                             |
| `name`        | `string`                 | `"data-table"` | MCP server name                                                  |
| `sortable`    | `string[]`               | —              | Columns `sort` may name; any other is refused. Always set it     |
| `viewUrl`     | `string`                 | —              | Absolute URL of the page showing the table; enables shared views |

## Tool Parameters (`query_table`)

| Parameter    | Type      | Default  | Description                                                          |
| ------------ | --------- | -------- | -------------------------------------------------------------------- |
| `filters`    | object?   | `{}`     | Auto-generated from BYOS schema (includes pagination)                |
| `format`     | enum      | `"json"` | `"json"` or `"metadata"`                                             |
| `columns`    | string[]? | all      | Return only these columns of each row                                |
| `facetLimit` | number?   | `20`     | Values per facet in `metadata`, most frequent first                  |
| `view`       | string?   | —        | A view link to read filters from. Only offered when `viewUrl` is set |

Pagination is handled via filter fields: `cursor` (Unix ms timestamp), `size` (rows per page, default 40), `direction` (`"prev"` or `"next"`). Sorting via `sort` (e.g. `{ id: "latency", desc: true }`).

Rules that keep an agent from being silently wrong or flooded:

- **Set `sortable`.** Without it `sort.id` is any string and a column `getData` does not order by returns the default order with no error. Derive it: `serializeSchema(tableSchema.definition).columns.filter((c) => c.sortable).map((c) => c.key)`. The manifest handler does this itself.
- **Return `nextCursor` from `getData`** (`string | number | null`; `null` = last page). Results then carry it and the agent passes it back as the cursor. Only return a cursor that pages the order the rows came in; under a sort it cannot page, leave it out (`null` claims the last page).
- `metadata` facets are cut to the `facetLimit` (default 20) most frequent values; each facet has `distinct` and, when cut, `truncated: true`. `total`/`min`/`max` cover the whole facet.
- A value outside an enum and a sort outside `sortable` are tool errors that list what is allowed. `columns`: the manifest handler refuses a name that is not a column; `createTableMCPHandler` returns the rows with `missingColumns` / `availableColumns`, since rows cannot tell a typo from a column that is empty on the page.

## Shared Views (`viewUrl`)

Both factories take `viewUrl`: the absolute URL of the page in the app that renders the table with URL filter state (nuqs adapter). When set:

- every result has a `viewUrl` — the page URL plus the call's filters and sort (no `cursor`/`size`/`direction`) — so the agent can hand a person a link to the exact view it queried;
- the tool accepts `view`: a link a person shares (or its query string, `?level=error`). Its filters are applied, `filters` overrides per column, and the result echoes the parsed `filters`.

A link is parsed, never fetched. A full link must point at the configured page (same origin and path, and any query parameter `viewUrl` itself carries), otherwise the call is a tool error. A relative `viewUrl` throws at handler creation.

## The Table in the Chat (`app`, MCP Apps)

`npx shadcn@latest add @data-table-filters/data-table-mcp-app`, then pass `app: tableApp` (from `@/lib/mcp-app`) to `createTableMCPHandlerFromManifest`. In MCP Apps hosts (Claude) a `query_table` result opens as the full table, starting from the agent's filters.

- The route serves one self-contained HTML view (~1 MB) as the `ui://data-table/table.html` resource; `query_table` carries `_meta.ui.resourceUri`.
- The resource declares `_meta.ui.csp` with no allowed origins, so the sandboxed view has no network: it loads pages through `table_page` and the manifest through `table_manifest`, two tools with `_meta.ui.visibility: ["app"]`. `table_page` rebuilds the request before forwarding it with the server's `headers`: column values through the table's parsers, `sort` on a sortable column, a positive integer `size`, `direction` `next`/`prev`, the `cursor` as the endpoint sent it (treat it as untrusted input). Nothing else (`uuid` and `live` included) is forwarded.
- The view pages forward from the endpoint's first page, echoing `nextCursor` untouched (plus `direction=next` with `backwardPagination`); it has no live mode.
- `query_table` adds `structuredContent` (the same result plus `viewSearch`, the query string the view starts from); the text content is unchanged.
- Manifest handler only: `createTableMCPHandler` has no list endpoint to page through.

## Schema Mapping (FieldConfig → Zod → JSON Schema)

| Field type                              | JSON Schema output                                |
| --------------------------------------- | ------------------------------------------------- |
| `field.string()`                        | `{ "type": "string" }`                            |
| `field.number()`                        | `{ "type": "number" }`                            |
| `field.boolean()`                       | `{ "type": "boolean" }`                           |
| `field.timestamp()`                     | `{ "type": "number" }` (Unix ms)                  |
| `field.stringLiteral(["a", "b"])`       | `{ "type": "string", "enum": ["a", "b"] }`        |
| `field.array(field.stringLiteral(...))` | `{ "type": "array", "items": { "enum": [...] } }` |

All filter fields are optional. Timestamps are deserialized from Unix ms to `Date` before reaching `getData`.

## Output Formats

**json** (default):

```json
{ "rows": [...], "total": 1234 }
```

**metadata** (facets only, no rows):

```json
{
  "total": 1234,
  "facets": {
    "level": { "rows": [{ "value": "error", "total": 42 }], "total": 1234 }
  }
}
```

## Client Configuration

Claude Code (`.mcp.json`):

```json
{
  "mcpServers": {
    "data-table-infinite": {
      "type": "http",
      "url": "http://localhost:3000/infinite/api/mcp"
    },
    "data-table-drizzle": {
      "type": "http",
      "url": "http://localhost:3000/drizzle/api/mcp"
    }
  }
}
```

## Architecture

```
src/lib/mcp/
  types.ts          – TableMCPConfig, GetDataOptions, GetDataResult
  schema-to-zod.ts  – FieldConfig → Zod (internal)
  deserialize.ts    – timestamp number → Date (internal)
  server.ts         – createTableMCPHandler() factory
  from-manifest.ts  – createTableMCPHandlerFromManifest() factory
  view.ts           – shared view links: build a `viewUrl`, read a `view` link (internal)
  index.ts          – Barrel exports
  __tests__/        – Unit tests for handler, schema-to-zod, deserialize

src/app/infinite/api/mcp/
  route.ts          – In-memory demo MCP route

src/app/drizzle/api/mcp/
  route.ts          – Drizzle/Postgres MCP route: from the manifest, with the table view
```

Per-request: fresh McpServer + WebStandardStreamableHTTPServerTransport (stateless, no session tracking).

## Dependencies

- `@modelcontextprotocol/sdk` — auto-installed via registry block
- `zod` — already present from core block

## Documentation

Docs page at `src/content/docs/12-mcp.mdx` (route: `/docs/mcp`). Covers installation, route setup, config, tool parameters, schema mapping, client configuration, and architecture.
