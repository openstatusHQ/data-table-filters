---
name: data-table-filters
description: >
  Install and extend data-table-filters — a React data table system with faceted filters
  (checkbox, input, slider, timerange), sorting, infinite scroll, virtualization, and BYOS
  state management. Delivered as 21 shadcn registry blocks installable via
  `npx shadcn@latest add`. Use when: (1) installing data-table-filters from the shadcn
  registry, (2) adding extension blocks (command palette, AI filters, cell renderers, sheet panel,
  store adapters, schema system, Drizzle helpers, query layer), (3) configuring store
  adapters (nuqs/zustand/memory), (4) generating table schemas from a data model,
  (5) wiring up server-side filtering with Drizzle ORM, (6) connecting the React Query
  fetch layer, (7) auto-inferring schemas from raw JSON data with DataTableAuto / inferSchemaFromJSON,
  (8) adding AI-powered natural language filtering, (9) exposing tables as MCP endpoints for AI agents,
  (10) troubleshooting integration issues.
  Triggers on mentions of "data-table-filters", "data-table.openstatus.dev", filterable data
  tables with shadcn, DataTableAuto, auto-infer, AI filters, MCP server, or any of the registry block names.
---

# Data Table Filters

A shadcn registry for building filterable, sortable data tables with infinite scroll and virtualization. Start with the core block, then extend with optional blocks for command palette, cell renderers, sheet panels, store adapters, schema generation, Drizzle ORM helpers, and React Query integration.

> **Prerequisite.** Works on either shadcn library: the CLI default, Base UI (`npx shadcn@latest init -d`), or Radix (`npx shadcn@latest init -b radix -p lyra`). CI installs into both and typechecks them on every registry change and nightly.

## Registry Blocks

Install any block via `npx shadcn@latest add @data-table-filters/<block>`. The CLI handles dependencies, path rewriting, and CSS variable injection.

| Block                            | Install                                            | What it adds                                                                                                               |
| -------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| **data-table**                   | `@data-table-filters/data-table`                   | Core: table engine, store, 4 filter types, memory adapter (64 files)                                                       |
| **data-table-filter-command**    | `@data-table-filters/data-table-filter-command`    | Command palette with history + keyboard shortcuts                                                                          |
| **data-table-cell**              | `@data-table-filters/data-table-cell`              | 12 cell renderers (text, code, number, bar, heatmap, gauge, badge, boolean, star, status-code, level-indicator, timestamp) |
| **data-table-sheet**             | `@data-table-filters/data-table-sheet`             | Row detail side panel (auto-installs cells)                                                                                |
| **data-table-nuqs**              | `@data-table-filters/data-table-nuqs`              | nuqs URL state adapter                                                                                                     |
| **data-table-zustand**           | `@data-table-filters/data-table-zustand`           | zustand state adapter                                                                                                      |
| **data-table-schema**            | `@data-table-filters/data-table-schema`            | Declarative schema system with `col.*` factories                                                                           |
| **data-table-drizzle**           | `@data-table-filters/data-table-drizzle`           | Drizzle ORM server-side helpers (auto-installs schema)                                                                     |
| **data-table-tinybird**          | `@data-table-filters/data-table-tinybird`          | Tinybird (ClickHouse) server-side handler: filters, facets, cursor, chart buckets                                          |
| **data-table-query**             | `@data-table-filters/data-table-query`             | React Query infinite query integration                                                                                     |
| **data-table-filter-command-ai** | `@data-table-filters/data-table-filter-command-ai` | AI-powered natural language → filter inference (provider-agnostic)                                                         |
| **data-table-mcp**               | `@data-table-filters/data-table-mcp`               | MCP server endpoint for AI agents (stateless, serverless-compatible)                                                       |
| **data-table-mcp-app**           | `@data-table-filters/data-table-mcp-app`           | Draws query results as the full table inside MCP Apps hosts such as Claude (requires mcp)                                  |
| **data-table-actions**           | `@data-table-filters/data-table-actions`           | Row and bulk actions rendered from server metadata (requires drizzle)                                                      |
| **data-table-remote**            | `@data-table-filters/data-table-remote`            | Headless table driven by an endpoint's manifest — schema, capabilities, row identity                                       |
| **data-table-proxy**             | `@data-table-filters/data-table-proxy`             | Same-origin route handler that adds an upstream API key server-side, for a key-protected endpoint                          |
| **data-table-chart**             | `@data-table-filters/data-table-chart`             | Timeline chart over the table: stacked buckets per level, drag to zoom the time filter                                     |
| **data-table-example-infinite**  | `@data-table-filters/data-table-example-infinite`  | Ready-to-run `/example` route: schema, mock API, infinite table with URL state                                             |
| **data-table-live**              | `@data-table-filters/data-table-live`              | Live mode: a toolbar button that polls for new rows, and the marker row                                                    |
| **data-table-example-tinybird**  | `@data-table-filters/data-table-example-tinybird`  | Ready-to-run `/example/logs` log viewer on Tinybird, with live mode and the timeline chart                                 |
| **data-table-example-postgres**  | `@data-table-filters/data-table-example-postgres`  | Ready-to-run `/example/postgres` log viewer on Postgres (Drizzle), with live mode and the timeline chart                   |

Blocks install by name from the shadcn registry directory; the JSON form `https://data-table.openstatus.dev/r/<block>.json` works too.

## Quick Start

1. Run `scripts/detect-stack.sh` to detect the user's project setup. It reports which component library the project is on — either works. If it prints `shadcn/ui: not initialized`, initialize with `npx shadcn@latest init -d` (or `init -b radix -p lyra` for Radix) first, then continue. No project at all yet? `pnpm dlx shadcn@latest init @data-table-filters/data-table-example-infinite --name logs-viewer --template next -p lyra` creates a Next.js app with shadcn initialized and a working `/example` route (timeline chart, filters, infinite scroll, row sheet) installed, with every block it needs (add `-b radix` before `-p lyra` for Radix). Requires pnpm (`npm i -g pnpm`); `npx` and `npm run dev` work the same if you prefer npm. Then `cd logs-viewer`, run the dev server, open http://localhost:3000/example, and edit `app/example/table-schema.ts` — or continue with step 2 for a table of your own.
2. Install core + schema: `npx shadcn@latest add @data-table-filters/data-table @data-table-filters/data-table-schema`
3. Scaffold a minimal working table (see below), or render `<DataTableAuto data={rows} />` when the data shape is unknown
4. Extend with additional blocks as needed

> **Next.js?** Use the [data-table-filters repo](https://github.com/openstatushq/data-table-filters) as a reference — it's a full Next.js app with all blocks wired up.

### Minimal Working Table (Memory Adapter)

> **Note:** `DataTableInfinite` internally renders `DataTableProvider`, which already wraps children with `ControlsProvider` and `DataTableStoreSync`. You do NOT need to add these separately. The only wrapper you need is `DataTableStoreProvider` (for the BYOS adapter).

```tsx
"use client";
import { DataTableInfinite } from "@/components/data-table/data-table-infinite";
import type { DataTableFilterField } from "@/components/data-table/types";
import { useMemoryAdapter } from "@/lib/store/adapters/memory";
import { DataTableStoreProvider } from "@/lib/store/provider/DataTableStoreProvider";
import type { ColumnDef } from "@tanstack/react-table";

const columns: ColumnDef<YourData>[] = [
  /* user's columns */
];
const filterFields: DataTableFilterField<YourData>[] = [
  /* user's filters */
];

export function MyTable({ data }: { data: YourData[] }) {
  const adapter = useMemoryAdapter(/* schema definition */);
  return (
    <DataTableStoreProvider adapter={adapter}>
      <DataTableInfinite
        columns={columns}
        data={data}
        filterFields={filterFields}
      />
    </DataTableStoreProvider>
  );
}
```

## Wiring Extension Blocks

After installing a block via `npx shadcn@latest add`, wire it into the table.

### Command Palette → `commandSlot`

```tsx
<DataTableInfinite
  commandSlot={<DataTableFilterCommand schema={schema} tableId="my-table" />}
/>
```

### Sheet Detail Panel → `sheetSlot`

```tsx
<DataTableInfinite
  sheetSlot={
    <DataTableSheetDetails title="Details">{content}</DataTableSheetDetails>
  }
/>
```

### Floating Bar (Bulk Actions) → `floatingBarSlot`

Add `col.select()` to the schema to enable multi-row selection with checkboxes. Wrap actions in `DataTableFloatingBar` — it reads selection state from context (same pattern as `DataTableSheetDetails` for `sheetSlot`).

```tsx
// In table-schema.tsx
export const tableSchema = createTableSchema({
  select: col.select().size(37),
  // ... other columns
});

// In client.tsx
import { DataTableFloatingBar } from "@/components/data-table/data-table-floating-bar";

<DataTableInfinite
  floatingBarSlot={
    <DataTableFloatingBar>
      {({ rows }) => (
        <Button variant="outline" size="sm" onClick={() => console.log(rows)}>
          Export ({rows.length})
        </Button>
      )}
    </DataTableFloatingBar>
  }
/>;
```

### Row Actions → `data-table-actions`

Install: `npx shadcn@latest add @data-table-filters/data-table-actions` (requires the drizzle block).

Actions are declared once on the server, next to their Drizzle handler. The list endpoint advertises them (`meta.actions`) and stamps each row with the ids that apply (`_actions`); the UI renders from that JSON and never learns what an action does.

```ts
// app/<table>/api/actions.ts
export const actionHandler = createActionHandler({
  db,
  table,
  filters,
  columnMapping, // same as createDrizzleHandler, plus the id column
  idColumn: "uuid",
  basePath: "/<table>/api/actions",
  actions: {
    acknowledge: {
      label: "Acknowledge",
      scope: ["row", "bulk", "filter"],
      when: { level: ["error"] }, // filter values — evaluated in JS for _actions, compiled to SQL as the WHERE guard
      handler: async (ctx, tx) =>
        (
          await tx
            .update(table)
            .set({ level: "warning" })
            .where(ctx.where)
            .returning()
        ).length,
    },
  },
});

// GET route: data = actionHandler.annotate(result.data); meta.actions = actionHandler.descriptors
// POST app/<table>/api/actions/[id]/route.ts: actionHandler.execute(id, await req.json(), { actor })
```

```tsx
// client.tsx
<DataTableActionsProvider
  actions={meta?.actions}
  getRowId={(r) => r.uuid}
  queryKeyPrefix="<prefix>"
>
  <DataTableInfinite
    columns={[...generateColumns(schema), createActionsColumn()]}
    floatingBarSlot={
      <DataTableFloatingBar>
        {({ rows }) => <DataTableActionsBar rows={rows} />}
      </DataTableFloatingBar>
    }
  />
</DataTableActionsProvider>
```

`_actions` is a hint; the handler's `ctx.where` (ids ∩ `when`) is the authority, so `applied` may be lower than the ids sent. Actions enqueue (flip a status), they don't execute. Outcomes are sonner toasts — mount `<Toaster />` once in the layout (`npx shadcn@latest add sonner`).

### Cell Renderers → column definitions

```tsx
import { DataTableCellBadge } from "@/components/data-table/data-table-cell";
// Use in columnDef.cell
```

### Custom Filter Types → `FILTER_COMPONENTS`

All 4 filter types ship with core. To add custom types:

```tsx
import { FILTER_COMPONENTS } from "@/components/data-table/data-table-filter-controls";
FILTER_COMPONENTS.myCustom = MyCustomFilterComponent;
```

### AI Command Palette → `commandSlot`

```tsx
<DataTableInfinite
  commandSlot={
    <DataTableFilterAICommand
      schema={filterSchema.definition}
      tableSchema={tableSchema.definition}
      api="/api/ai-filters"
      tableId="my-table"
    />
  }
/>
```

Requires an API route that streams AI results. See [references/ai-filters.md](references/ai-filters.md).

### All Slot Props

`DataTableInfinite` accepts: `commandSlot`, `sheetSlot`, `toolbarActions`, `chartSlot`, `footerSlot`, `floatingBarSlot`.

See [references/component-catalog.md](references/component-catalog.md) for full wiring details.

## Store Adapter Configuration

- **memory** (default) — Ephemeral, zero config. For prototyping, embedded components, builders.
- **nuqs** — URL state. Shareable links, bookmarkable filters. Requires framework setup.
- **zustand** — Client state. For existing zustand apps, complex app state.

Install adapter block, swap in provider. See [references/store-adapters.md](references/store-adapters.md).

## Schema Generation

Install: `npx shadcn@latest add @data-table-filters/data-table-schema`

Map data model → `createTableSchema` + `col.*`:

- `string` → `col.string().filterable("input")`
- `number` → `col.number().filterable("slider", { min, max })`
- `boolean` → `col.boolean().filterable("checkbox")`
- `Date` → `col.timestamp().filterable("timerange")`
- `enum` → `col.enum(values).filterable("checkbox")`

- `select` → `col.select()` (checkbox row selection, not filterable)

Presets: `col.presets.logLevel()`, `.httpStatus()`, `.duration()`, `.timestamp()`, `.traceId()`, `.pathname()`, `.httpMethod()`.

> **Call `generateColumns` in a `"use client"` file, never in a server component.** It lives in a `"use client"` module (its columns carry cell renderers), so a Next.js `page.tsx` or `layout.tsx` without the directive only gets a reference to it: `tsc` passes and `next build` then fails with "Attempted to call generateColumns() from the server but generateColumns is on the client". Split the App Router files like this:

```tsx
// app/logs/table-schema.ts: no directive, so the route handler can import it too
export const tableSchema = createTableSchema({
  /* col.* */
});
```

```tsx
// app/logs/client.tsx
"use client";

const columns = generateColumns<Row>(tableSchema.definition); // module scope of the client file
const filterFields = generateFilterFields<Row>(tableSchema.definition);

export function Client() {
  /* DataTableStoreProvider + DataTableInfinite columns={columns} */
}
```

```tsx
// app/logs/page.tsx: server component, renders the client file and takes nothing else from it
export default function Page() {
  return (
    <Suspense>
      <Client />
    </Suspense>
  );
}
```

`createTableSchema`, `col`, `generateFilterFields`, `generateFilterSchema` and `generateSheetFields` have no directive and run on the server as well.

See [references/schema-api.md](references/schema-api.md).

## Auto-Infer (Zero-Config from JSON)

For raw JSON data with no predefined schema, use `DataTableAuto` or the lower-level `inferSchemaFromJSON` + `createTableSchema.fromJSON` pipeline. This auto-generates columns, filters, sheet fields, and column visibility from the data itself.

### DataTableAuto Component

Drop-in component — pass JSON data, get a fully functional table:

```tsx
import { DataTableAuto } from "@/components/data-table/data-table-auto";
import data from "./data.json";

export default function Page() {
  return <DataTableAuto data={data} />;
}
```

Includes command palette and sheet detail panel out of the box. See the `/auto` route in this repo for a working example.

### Lower-Level API

```tsx
import { inferSchemaFromJSON } from "@/lib/table-schema/infer";
import { createTableSchema } from "@/lib/table-schema";

const schemaJson = inferSchemaFromJSON(data);
const { definition } = createTableSchema.fromJSON(schemaJson);
```

See [references/auto-infer.md](references/auto-infer.md) for inference heuristics, smart enhancements, and customization.

## Server-Side Integration

Install: `npx shadcn@latest add @data-table-filters/data-table-drizzle`

Scaffold route handler with `createDrizzleHandler({ db, table, columnMapping, cursorColumn, schema })`.

For non-Drizzle ORMs: implement response shape `{ data, facets, totalRowCount, filterRowCount, nextCursor, prevCursor }`.

See [references/drizzle-integration.md](references/drizzle-integration.md).

## Fetch Layer

Install: `npx shadcn@latest add @data-table-filters/data-table-query`

Wire `createDataTableQueryOptions({ queryKeyPrefix, apiEndpoint, searchParamsSerializer })`.

Defaults to a same-origin `fetch` and a SuperJSON body. For anyone else's API, pass `transport` (`baseUrl`, `headers` as a sync/async function, `credentials`, `parseResponse`) and a `pagination` strategy — `timestampCursorPagination()` (default, bidirectional), `opaqueCursorPagination()`, or `offsetPagination({ size })`. `schemaJsonParser(schema)` revives timestamp columns from plain ISO strings, so the endpoint need not adopt SuperJSON. A non-2xx or unparseable body throws `DataTableFetchError` with `status`, `url` and a body snippet.

See [references/fetch-layer.md](references/fetch-layer.md).

## Headless Table (Point at an Endpoint)

Install: `npx shadcn@latest add @data-table-filters/data-table-remote`

For a table whose data and endpoint are owned elsewhere, with no per-column code in the app.

**Server** — publish a manifest describing the table:

```ts
// app/<table>/api/schema/route.ts
const handler = createTableManifestHandler(
  createTableManifest({
    schema: tableSchema,
    primaryKey: "uuid", // the column that identifies a row on the wire
    rowLabel: "{method} {pathname}", // template over column keys, for a11y
    capabilities: { facets: true, totalRowCount: true, chart: true },
    defaults: { sort: { id: "date", desc: true }, size: 40 },
  }),
);
export const GET = (request: Request) => handler(request);
```

Pass a function instead of a value when the manifest depends on the request (per-tenant columns, permission-dependent actions). Served with an ETag, so a revalidation is a 304.

**Client**:

```tsx
<DataTableRemote
  manifestEndpoint="/logs/api/schema" // data endpoint defaults to this minus /schema
  initialManifest={snapshot} // optional — skips the round trip before first paint
  transport={{ headers: async () => ({ authorization: await token() }) }}
  renderers={{ pathname: { cell: (v) => <PathnameCell value={String(v)} /> } }}
/>
```

Key points:

- **Capabilities default to off.** Declare only what the endpoint implements; the table degrades (client-side faceting, blank counts, no live button, no chart) rather than rendering empty.
- **Renderers do not serialize.** Named displays (`badge`, `bar`, `status-code`, …) travel as data; use `applyRenderers` / the `renderers` prop for the rest. The descriptor is untouched, so the schema still round-trips.
- **The manifest is untrusted.** Bounded columns and actions; action `href`s restricted to the page's origin unless allow-listed via `allowedActionOrigins`.
- **Snapshot to avoid the round trip.** `pullManifestModule(url)` writes a typed module; pass it as `initialManifest`. It still revalidates at runtime.
- **The query string is derived from the manifest.** `searchParamsSerializer` is optional; pass it only when the app already has one. A filterable column keyed `cursor`, `direction`, `size`, `sort`, `uuid`, `live` (or the pagination strategy's own key, e.g. `offset`) loses its filter with a console warning.
- **Slots can read the resolved manifest.** `commandSlot` and `toolbarActions` take a node or a function of `{ manifest, filterSchema, tableId, refresh, fetchPreviousPage? }`; `sheetSlot` receives the same context as its second argument.
- **Actions are the host's to draw.** The block does not depend on `data-table-actions`. Wrap it in `DataTableActionsProvider` with `manifest.actions`, pass `extraColumns={[createActionsColumn()]}` (a stable array) and put `DataTableActionsBar` in `floatingBarSlot`. Do this only for a manifest you serve yourself.
- **Verify an endpoint** with `runEndpointConformance({ url, manifest })` and `formatConformanceReport`. `size` is a target: a group of rows sharing one timestamp cursor value may exceed it.
- **A long-lived API key belongs in a proxy, never in `transport.headers`** (that runs in the browser; it is for short-lived per-user tokens). Install `@data-table-filters/data-table-proxy`, put ``export const { GET } = createTableProxyHandler({ upstream: "https://api.example.com/orders", headers: () => ({ authorization: `Bearer ${process.env.ORDERS_API_KEY}` }), authorize })`` in `app/api/orders/route.ts` and `export { GET } from "../route";` in `app/api/orders/schema/route.ts`, then render `<DataTableRemote manifestEndpoint="/api/orders/schema" />`. The upstream is fixed by config (only the query string is forwarded), browser cookies and `authorization` are not forwarded unless listed in `forwardHeaders`, and upstream `set-cookie` is stripped. Pass `authorize` to require a signed-in user — without it anyone who can reach the route reads the data with your key.

## Troubleshooting

- **`Attempted to call generateColumns() from the server`** (at `next build`, after `tsc` passed): the call sits in a server component. Move it into a `"use client"` file — see Schema Generation.
- **Missing CSS vars**: Core injects `--color-success/warning/error/info`. Check cssVars applied to CSS.
- **Import path mismatches**: shadcn CLI rewrites `@/` paths per `components.json` aliases.
- **nuqs: silent failure or crash**: Two required setup steps — `<NuqsAdapter>` in root layout AND `<Suspense>` around the table component. See [references/store-adapters.md](references/store-adapters.md).
- **nuqs: filters not applied from URL on load**: Pass server-parsed search params as `initialState` to the nuqs adapter. See the SSR Hydration section in [references/store-adapters.md](references/store-adapters.md).
- **nuqs: phantom filters with empty string**: Use `field.string()` (null default), not `field.string().default("")`.
- **Sheet dropdown missing**: `SheetField.type` must match the filter type (not `"readonly"`) to get the filter dropdown. Use `generateSheetFields()` to auto-derive from filter config.
- **Filter not rendering**: Verify filter type string matches `FILTER_COMPONENTS` key.
- **Tailwind v4**: Registry targets v4. Class syntax differs from v3.
