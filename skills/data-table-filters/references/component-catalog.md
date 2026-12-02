# Component Catalog

> **Prerequisite.** Works on either shadcn library: the CLI default, Base UI (`npx shadcn@latest init -d`), or Radix (`npx shadcn@latest init -b radix -p lyra`). CI installs into both and typechecks them on every registry change and nightly.

All extension blocks install via `npx shadcn@latest add @data-table-filters/<block>`.

## Table of Contents

- [Command Palette](#command-palette)
- [Cell Renderers](#cell-renderers)
- [Sheet Detail Panel](#sheet-detail-panel)
- [Store Adapters](#store-adapters)
- [Schema System](#schema-system)
- [Drizzle Helpers](#drizzle-helpers)
- [Query Layer](#query-layer)
- [Headless Table](#headless-table)
- [DataTableInfinite Slot Props Reference](#datatableinfinite-slot-props-reference)
- [Timeline Chart](#timeline-chart)
- [Example: infinite table](#example-infinite-table)

---

## Command Palette

**Block:** `data-table-filter-command`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-filter-command`
**Auto-resolves:** core block, shadcn `command` + `kbd` + `separator`, `date-fns`, `lucide-react`

### Props

```tsx
interface DataTableFilterCommandProps {
  schema: SchemaDefinition; // For parsing/serializing filter values
  tableId?: string; // Namespace for localStorage history
}
```

### Wiring

Pass as `commandSlot` to `DataTableInfinite`:

```tsx
import { DataTableFilterCommand } from "@/components/data-table/data-table-filter-command";

<DataTableInfinite
  commandSlot={
    <DataTableFilterCommand
      schema={filterSchema.definition}
      tableId="my-table"
    />
  }
  // ...other props
/>;
```

The command palette uses `useDataTable()` internally to access table context. No additional wiring needed.

---

## Cell Renderers

**Block:** `data-table-cell`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-cell`
**Auto-resolves:** core block, shadcn `tooltip` + `hover-card`, `sonner`, `@date-fns/utc`

### Available Cells

| Component                     | Use for                                     |
| ----------------------------- | ------------------------------------------- |
| `DataTableCellText`           | Plain text with optional tooltip            |
| `DataTableCellCode`           | Monospace code snippets                     |
| `DataTableCellBadge`          | Colored badge labels                        |
| `DataTableCellBoolean`        | Boolean yes/no indicators                   |
| `DataTableCellNumber`         | Formatted numbers with optional unit        |
| `DataTableCellBar`            | Numbers with a proportional bar behind      |
| `DataTableCellHeatmap`        | Numbers shaded by their position in a range |
| `DataTableCellGauge`          | Numbers with a circular gauge               |
| `DataTableCellStar`           | Ratings as a filled or outlined star        |
| `DataTableCellStatusCode`     | HTTP status codes with color                |
| `DataTableCellLevelIndicator` | Log level indicators                        |
| `DataTableCellTimestamp`      | Formatted timestamps with hover detail      |

### Wiring

Import and use in column definitions:

```tsx
import {
  DataTableCellBadge,
  DataTableCellTimestamp,
} from "@/components/data-table/data-table-cell";

const columns: ColumnDef<MyData>[] = [
  {
    accessorKey: "status",
    cell: ({ row }) => <DataTableCellBadge value={row.original.status} />,
  },
];
```

---

## Sheet Detail Panel

**Block:** `data-table-sheet`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-sheet`
**Auto-resolves:** core block + cell renderers block, shadcn `button` + `dropdown-menu` + `kbd` + `separator` + `skeleton` + `tooltip`

### Components

- `DataTableSheetDetails` — Main sheet wrapper with title
- `DataTableSheetContent` — Row content renderer (uses cell renderers)
- `DataTableSheetRowAction` — Row click action to open sheet
- `DataTableSheetSkeleton` — Loading skeleton

### Props

```tsx
interface DataTableSheetDetailsProps {
  title?: React.ReactNode;
  titleClassName?: string;
  children?: React.ReactNode;
}
```

### Wiring

Pass as `sheetSlot` to `DataTableInfinite`:

```tsx
import { DataTableSheetDetails } from "@/components/data-table/data-table-sheet/data-table-sheet-details";
import { MemoizedDataTableSheetContent } from "@/components/data-table/data-table-sheet/data-table-sheet-content";

<DataTableInfinite
  sheetSlot={
    <DataTableSheetDetails title="Request Details">
      <MemoizedDataTableSheetContent
        filterFields={filterFields}
        sheetFields={sheetFields}
      />
    </DataTableSheetDetails>
  }
/>;
```

---

## Store Adapters

See [store-adapters.md](store-adapters.md) for full setup details.

### nuqs (URL state)

**Block:** `data-table-nuqs`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-nuqs`

### zustand (client state)

**Block:** `data-table-zustand`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-zustand`

---

## Schema System

**Block:** `data-table-schema`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-schema`

See [schema-api.md](schema-api.md) for full API.

---

## Drizzle Helpers

**Block:** `data-table-drizzle`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-drizzle`

See [drizzle-integration.md](drizzle-integration.md) for handler API.

---

## Query Layer

**Block:** `data-table-query`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-query`

See [fetch-layer.md](fetch-layer.md) for setup.

---

## Headless Table

**Block:** `data-table-remote`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-remote`

Renders a whole table from an API endpoint's manifest — columns, filters, sheet fields, row identity and URL state — with no per-column code in the app. Requires `data-table-schema`, `data-table-query` and a store adapter.

```tsx
import { DataTableRemote } from "@/components/data-table/data-table-remote";

<DataTableRemote manifestEndpoint="/logs/api/schema" />;
```

| Prop                             | Purpose                                                                                                     |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `manifestEndpoint`               | `GET`s a `TableManifest` (required)                                                                         |
| `dataEndpoint`                   | Rows. Defaults to `manifestEndpoint` with a trailing `/schema` stripped                                     |
| `transport`                      | Base URL, headers, credentials, response parsing                                                            |
| `pagination`                     | Cursor / opaque-cursor / offset strategy                                                                    |
| `searchParamsSerializer`         | Optional. The query string is derived from the manifest when omitted                                        |
| `initialManifest`                | Build-time snapshot or server prefetch — skips the round trip                                               |
| `renderers`                      | Renderer closures by column key, for what named displays cannot cover                                       |
| `loadingSlot` / `errorSlot`      | While the manifest is in flight, and when it fails                                                          |
| `chartSlot`                      | `(chartData, config) => ReactNode`, only when the endpoint declares a chart                                 |
| `sheetSlot`                      | `(sheetFields, context) => ReactNode`                                                                       |
| `commandSlot` / `toolbarActions` | A node, or `(context) => ReactNode` with `{ manifest, filterSchema, tableId, refresh, fetchPreviousPage? }` |
| `floatingBarSlot`                | Bar shown while rows are selected, e.g. the actions bar                                                     |
| `extraColumns`                   | Host columns appended after the manifest's, e.g. `createActionsColumn()`. Must be a stable array            |
| `defaultColumnVisibility`        | Applied over the manifest's defaults, e.g. `{ actions: false }`                                             |
| `getRowClassName`                | Per-row styling — presentation policy the manifest deliberately omits                                       |

Server side: `createTableManifest({ schema, primaryKey, rowLabel?, capabilities, chart?, actions?, defaults? })` and `createTableManifestHandler(manifest | (request) => manifest)`.

Capabilities (`facets`, `totalRowCount`, `filterRowCount`, `chart`, `backwardPagination`, `actions`) all default to **off**; the table degrades rather than rendering empty. Verify an endpoint with `runEndpointConformance({ url, manifest })`.

The block does not draw actions itself. To draw them, install `data-table-actions`, wrap the table in `DataTableActionsProvider` with `manifest.actions`, and place `createActionsColumn()` through `extraColumns` and `DataTableActionsBar` through `floatingBarSlot` — only for a manifest you serve yourself.

A filterable column keyed `cursor`, `direction`, `size`, `sort`, `uuid`, `live` or the pagination strategy's own key loses its filter with a console warning: those are request parameters already.

---

## Key-Protected Endpoint Proxy

**Block:** `data-table-proxy`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-proxy`

A same-origin route handler for an upstream table API that needs an API key. The key is added server-side, so it never reaches the browser; `transport.headers` is only for short-lived per-user tokens.

```ts
// app/api/orders/route.ts — rows
import { createTableProxyHandler } from "@/lib/proxy";

export const { GET } = createTableProxyHandler({
  upstream: "https://api.example.com/orders", // manifest: `${upstream}/schema`
  headers: () => ({ authorization: `Bearer ${process.env.ORDERS_API_KEY}` }),
  authorize: async (request) => !!(await getSession(request)),
});

// app/api/orders/schema/route.ts — manifest
export { GET } from "../route";
```

Then `<DataTableRemote manifestEndpoint="/api/orders/schema" />`.

| Option             | Purpose                                                                                                                          |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| `upstream`         | Fixed data URL (absolute http(s), no query). Only the incoming query string is forwarded                                         |
| `manifestUpstream` | Manifest URL, when it is not `${upstream}/schema`                                                                                |
| `headers`          | `HeadersInit` or `(request) => HeadersInit \| Promise<HeadersInit>`, evaluated per request                                       |
| `forwardHeaders`   | Browser headers to forward. By default only `accept` and `if-none-match`: no cookies, no auth                                    |
| `authorize`        | `(request) => boolean \| Response \| Promise<boolean \| Response>`. `false` → 401, a `Response` is returned as-is                |
| `timeoutMs`        | Deadline for the upstream request, default `30000`; `0` disables it. Expiry before headers → 504; after, the stream is cut short |

`GET` serves the manifest when the path ends in `/schema` and the rows otherwise; `data` and `manifest` are the same handlers without the routing. GET only (405 otherwise); upstream `set-cookie`, hop-by-hop and CORS headers are stripped; upstream 401/403 pass through; a network failure, or an upstream redirect (never followed), is a 502 that names neither the URL nor any header; an upstream that has not sent its response headers within `timeoutMs` (30 s by default) is aborted and answered with a 504; a body still streaming at the deadline is cut off mid-stream, since the 200 is already sent (the body is never buffered). With `authorize`, a non-empty `forwardHeaders` or a function `headers`, the response may be per-user, so `cache-control` is replaced with `private, no-store`; otherwise the upstream value passes through. **Without `authorize`, anyone who can reach the route reads the upstream data with your key.**

---

## DataTableInfinite Slot Props Reference

| Prop              | Type              | Where it renders                            |
| ----------------- | ----------------- | ------------------------------------------- |
| `commandSlot`     | `React.ReactNode` | Top bar area                                |
| `sheetSlot`       | `React.ReactNode` | After main content (overlay)                |
| `toolbarActions`  | `React.ReactNode` | Inside toolbar (extra buttons)              |
| `chartSlot`       | `React.ReactNode` | Top bar area                                |
| `footerSlot`      | `React.ReactNode` | Sidebar footer                              |
| `floatingBarSlot` | `React.ReactNode` | Fixed bar at viewport bottom (bulk actions) |

### Floating Bar (Bulk Actions)

Enable multi-row selection by adding `col.select()` to the schema. Wrap bulk action buttons in `DataTableFloatingBar` — it reads selection state from `DataTableProvider` context (same pattern as `DataTableSheetDetails` for `sheetSlot`).

```tsx
import { DataTableFloatingBar } from "@/components/data-table/data-table-floating-bar";

// In schema
const tableSchema = createTableSchema({
  select: col.select().size(37),
  // ...
});

// In client
<DataTableInfinite
  floatingBarSlot={
    <DataTableFloatingBar>
      {({ rows }) => (
        <Button variant="outline" size="sm">
          Export ({rows.length})
        </Button>
      )}
    </DataTableFloatingBar>
  }
/>;
```

## Timeline Chart

**Block:** `data-table-chart`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-chart`
**Depends on:** data-table, shadcn `chart` and `button` (installed automatically)

```tsx
import { TimelineChart } from "@/components/data-table/data-table-chart/timeline-chart";

<DataTableInfinite
  chartSlot={
    <TimelineChart
      data={meta?.chartData ?? []}
      columnId="date" // the timerange column the zoom writes to
      series={[
        { key: "error", label: "Error" },
        { key: "warning", label: "Warning" },
        { key: "info", label: "Info" },
      ]}
    />
  }
/>;
```

A stacked bar per time bucket, one series per key, above the table. Dragging across buckets selects a range; Zoom writes it to the `columnId` time filter. `series` is bottom-up stack order and doubles as the tooltip order; omit it and every numeric key of the first point becomes a series. Colours default to `var(--<key>)`, which the core block defines for `success`, `warning`, `error` and `info`.

The endpoint returns the points as `meta.chartData` (`{ timestamp, [key]: number }[]`). The Drizzle handler computes them in SQL; for rows in memory, `bucketChartData(rows, { timestamp, series, keys, range })` from `@/lib/data-table/chart-data` builds them with the same bucket ladder.

## Example: infinite table

**Block:** `data-table-example-infinite`
**Install:** `npx shadcn@latest add @data-table-filters/data-table-example-infinite`
**Depends on:** data-table, data-table-schema, data-table-query, data-table-nuqs, data-table-sheet, data-table-cell, data-table-filter-command, data-table-chart (installed automatically)

Ships a working `/example` route into `app/example/`: `table-schema.ts` (the one definition every surface reads), `schema.ts` (URL state via nuqs), `data.ts` (5,000 seeded mock rows), `api/route.ts` (in-memory filtering, facets, chart buckets and cursor pagination with the same semantics as the Drizzle handler), `client.tsx`, `page.tsx`, and `layout.tsx` (React Query and nuqs providers scoped to the route). Use it to see the table running before wiring real data; change the columns in `table-schema.ts`, or delete the folder afterwards. To create a whole project around it: `pnpm dlx shadcn@latest init @data-table-filters/data-table-example-infinite --name logs-viewer --template next -p lyra`.
