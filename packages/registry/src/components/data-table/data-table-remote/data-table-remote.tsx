"use client";

import { DataTableInfinite } from "@dtf/registry/components/data-table/data-table-infinite";
import type {
  DataTableFilterField,
  SheetField,
} from "@dtf/registry/components/data-table/types";
import { useTableManifest } from "@dtf/registry/hooks/use-table-manifest";
import type { UseTableManifestOptions } from "@dtf/registry/hooks/use-table-manifest";
import {
  applyFacets,
  autoParser,
  createDataTableQueryOptions,
  DataTableAuthError,
  getFacetedMinMaxValues,
  getFacetedUniqueValues,
  getMetaPage,
  refreshDataTableQuery,
  REQUEST_PARAMS,
  type BaseChartSchema,
  type PaginationStrategy,
  type Transport,
} from "@dtf/registry/lib/data-table";
import { isFilterOperator } from "@dtf/registry/lib/delimiters";
import { useNuqsAdapter } from "@dtf/registry/lib/store/adapters/nuqs";
import { schemaToNuqsParsers } from "@dtf/registry/lib/store/adapters/nuqs/parser-bridge";
import { useFilterState } from "@dtf/registry/lib/store/hooks/useFilterState";
import { DataTableStoreProvider } from "@dtf/registry/lib/store/provider/DataTableStoreProvider";
import { field } from "@dtf/registry/lib/store/schema";
import { toSortList } from "@dtf/registry/lib/store/schema/field";
import type { SchemaDefinition } from "@dtf/registry/lib/store/schema/types";
import {
  applyRenderers,
  createRowAccessors,
  createTableSchema,
  generateColumns,
  generateFilterFields,
  generateFilterSchema,
  generateSheetFields,
  getDefaultColumnVisibility,
  TableManifestAuthError,
  type RendererOverrides,
  type SchemaJSON,
  type TableChartConfig,
  type TableManifest,
  type TableManifestAuth,
} from "@dtf/registry/lib/table-schema";
import type { DataTableFeatures } from "@dtf/registry/lib/table/features";
import {
  useInfiniteQuery,
  useQueryClient,
  type FetchPreviousPageOptions,
} from "@tanstack/react-query";
import type { ColumnDef, ColumnPinningState } from "@tanstack/react-table";
import * as React from "react";

/**
 * A data table that renders from an endpoint rather than from local code.
 *
 * Point it at a manifest URL and a list URL and it draws the columns, the
 * filters, the sheet and the counts — none of which it knows anything about at
 * build time. Row actions are the host's to draw: the manifest carries their
 * descriptors, and `extraColumns` and `floatingBarSlot` are where the actions
 * block's column and bulk bar go.
 *
 * ## Why two components
 *
 * The URL-state adapter's parsers are derived from the schema, and
 * `useNuqsAdapter(schema, …)` needs one at first render. A hook cannot be
 * called conditionally, so the manifest has to resolve one level above
 * everything built from it. `DataTableRemote` resolves it; `RemoteTable` is
 * mounted only once it has, and so has a stable hook order for its whole life.
 *
 * Remounting on a schema change is deliberate rather than incidental: table
 * state (sorting, visibility, filters) is keyed by column, and carrying it
 * across a schema swap resurrects state for columns that no longer exist.
 */

type RemoteRow = Record<string, unknown>;

export type DataTableRemoteProps = {
  /** `GET`s a `TableManifest`. See `createTableManifestHandler`. */
  manifestEndpoint: string;
  /** `GET`s rows. Defaults to `manifestEndpoint` with `/schema` stripped. */
  dataEndpoint?: string;
  /**
   * Base URL, headers, credentials, response parsing.
   *
   * Without `parseResponse`, the body is read by `autoParser` over the
   * manifest's schema: a SuperJSON body (this library's handlers) and plain
   * JSON with ISO or epoch timestamps (any other endpoint) both work, and
   * timestamp columns come back as `Date`. A `parseResponse` given here wins.
   */
  transport?: Transport<RemoteRow[], unknown>;
  /** Defaults to a bidirectional timestamp cursor. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pagination?: PaginationStrategy<any>;
  /**
   * Serializes filter state into a query string for the data endpoint.
   *
   * Optional: a serializer written ahead of time has to be built from a schema,
   * and a table pointed at an endpoint does not have one until the manifest
   * arrives. Left out, one is derived from the manifest — see
   * `createRemoteSearchParamsSerializer`.
   */
  searchParamsSerializer?: (search: Record<string, unknown>) => string;
  /** A build-time snapshot or a server prefetch — skips the manifest round trip. */
  initialManifest?: TableManifest;
  manifestOptions?: Omit<UseTableManifestOptions, "initialManifest">;
  /**
   * Renderer closures to attach by column key.
   *
   * A schema crossing the wire carries named displays (`badge`, `bar`,
   * `status-code`, …) but not closures, so this is how an app draws the one or
   * two columns the named set does not cover while every other column stays
   * declarative. See `applyRenderers`.
   */
  renderers?: RendererOverrides;
  /**
   * Columns appended after the manifest's.
   *
   * For a column that is not data: a row-actions menu
   * (`createActionsColumn()` from the actions block), or a cell computed across
   * several columns. A manifest describes columns of data, so these are the
   * host's. Keep the array stable — a module constant — or the table rebuilds
   * its columns on every render.
   */
  extraColumns?: ColumnDef<DataTableFeatures, RemoteRow>[];
  /**
   * Visibility defaults applied over the manifest's, by column id. This is how
   * an extra column ships hidden until enabled from the view options.
   */
  defaultColumnVisibility?: Record<string, boolean>;
  /**
   * Columns pinned to the left (`start`) or right (`end`) edge until the user
   * changes it, by column id. Keep the object stable — a module constant.
   */
  defaultColumnPinning?: ColumnPinningState;
  /** Distinguishes this table's URL state and query cache from another's. */
  tableId?: string;
  /** Rendered while the manifest is in flight. */
  loadingSlot?: React.ReactNode;
  /**
   * Rendered when the manifest could not be loaded, or when the data endpoint
   * answers 401/403 (`DataTableAuthError`). Left out, an auth failure renders a
   * message naming the scheme the endpoint wants; see `describeAuthFailure`.
   */
  errorSlot?: (error: Error) => React.ReactNode;
  className?: string;
} & RemoteSlots;

/**
 * What a slot can be built from once the manifest has resolved.
 *
 * The host renders `DataTableRemote` before any of this exists, so a slot that
 * needs it — a command palette parsing against the filter schema, a live button
 * that pages backwards — is a function of this context rather than a node.
 */
export type RemoteSlotContext = {
  manifest: TableManifest;
  /** The URL-state schema derived from the manifest's columns. */
  filterSchema: SchemaDefinition;
  tableId: string;
  /** Reload the list from "now". See `refreshDataTableQuery`. */
  refresh: () => Promise<void>;
  /** Only when the endpoint declares `backwardPagination`. */
  fetchPreviousPage?: (options?: FetchPreviousPageOptions) => Promise<unknown>;
};

type RemoteSlot =
  | React.ReactNode
  | ((context: RemoteSlotContext) => React.ReactNode);

/** Host-supplied pieces the manifest cannot describe. */
export type RemoteSlots = {
  commandSlot?: RemoteSlot;
  toolbarActions?: RemoteSlot;
  footerSlot?: React.ReactNode;
  floatingBarSlot?: React.ReactNode;
  /**
   * Given the chart points and the manifest's chart config, when the endpoint
   * says it has a chart. Not rendered at all when it does not.
   */
  chartSlot?: (
    chartData: BaseChartSchema[],
    config: TableChartConfig | undefined,
  ) => React.ReactNode;
  sheetSlot?: (
    fields: SheetField<RemoteRow>[],
    context: RemoteSlotContext,
  ) => React.ReactNode;
  /** Per-row styling, which no manifest field describes. */
  getRowClassName?: Parameters<
    typeof DataTableInfinite<RemoteRow>
  >[0]["getRowClassName"];
};

/** `/api/logs/schema` → `/api/logs`; anything else is returned unchanged. */
export function defaultDataEndpoint(manifestEndpoint: string): string {
  return manifestEndpoint.replace(/\/schema\/?$/, "") || "/";
}

/** A value outside the schema: a page param the pagination strategy added. */
function serializeLoose(value: unknown): string | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : String(time);
  }
  if (
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return String(value);
  }
  return null;
}

/**
 * A search-params serializer for a schema that is only known at runtime.
 *
 * Schema keys go through the same parsers the URL state uses, so the endpoint
 * sees exactly what the address bar shows (`?latency=100-3000`,
 * `?sort=date.desc`). Keys outside the schema are the pagination strategy's —
 * `cursor`, `direction`, `offset`, `size` — and are written as plain values,
 * with a `Date` as epoch milliseconds. An allow-list serializer would drop them
 * and every page would be the first page.
 *
 * `null`, `undefined` and `[]` are omitted, which is what
 * `createDataTableQueryOptions` relies on to clear a key.
 */
export function createRemoteSearchParamsSerializer(
  schema: SchemaDefinition,
): (search: Record<string, unknown>) => string {
  const parsers = schemaToNuqsParsers(schema) as Record<
    string,
    { serialize?: (value: unknown) => string } | undefined
  >;

  return (search) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(search)) {
      if (value === null || value === undefined) continue;
      if (Array.isArray(value) && value.length === 0) continue;

      const parser = Object.hasOwn(parsers, key) ? parsers[key] : undefined;
      let serialized: string | null;
      try {
        serialized = parser?.serialize
          ? parser.serialize(value)
          : serializeLoose(value);
      } catch {
        // A value the parser cannot write is not a filter the endpoint could
        // have read either.
        continue;
      }
      if (serialized === null || serialized === "") continue;
      params.set(key, serialized);
    }
    const query = params.toString();
    return query ? `?${query}` : "";
  };
}

const RESERVED_PARAMS: ReadonlySet<string> = new Set(
  Object.values(REQUEST_PARAMS),
);

/**
 * Drop the filter of any column whose key is a reserved request parameter.
 *
 * A filter is written to the URL and to the request under its column key, and
 * `cursor`, `direction`, `size`, `sort`, `uuid` and `live` already mean
 * something there. A filterable column named `uuid` would share its parameter
 * with the open row: the control would render and never apply. The column
 * itself stays — it is only the filter that has nowhere to live — and the
 * collision is reported rather than left to be discovered.
 *
 * `pageParamKeys` are the pagination strategy's own: `offset` for
 * `offsetPagination`, or whatever a custom strategy named its cursor. They are
 * cleared from the cache key and rewritten per page, so a filter under one of
 * them would be overwritten before it reached the endpoint.
 */
export function withoutReservedFilters(
  schema: SchemaJSON,
  warn: (message: string) => void = () => {},
  pageParamKeys: readonly string[] = [],
): SchemaJSON {
  let changed = false;
  const columns = schema.columns.map((column) => {
    const reserved =
      RESERVED_PARAMS.has(column.key) || pageParamKeys.includes(column.key);
    if (!column.filter || !reserved) return column;
    changed = true;
    warn(
      `Dropped the filter on column ${JSON.stringify(column.key)}: the key is a reserved request parameter`,
    );
    return { ...column, filter: null };
  });
  return changed ? { ...schema, columns } : schema;
}

/**
 * State the table writes that is not a column filter: the sort, the row whose
 * detail is open, and live mode. They share the URL with the filters, so they
 * are part of the same schema, and they are left out wherever the filters are
 * read back as filters.
 */
const VIEW_STATE_KEYS = ["sort", "uuid", "live"] as const;

/** The filter state without the view state, as TanStack column filters. */
export function toColumnFilters(
  search: Record<string, unknown>,
): { id: string; value: unknown }[] {
  return Object.entries(search)
    .filter(([id]) => !(VIEW_STATE_KEYS as readonly string[]).includes(id))
    .map(([id, value]) => ({ id, value }))
    .filter(({ value }) => {
      if (value === null || value === undefined) return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    });
}

/**
 * A developer-facing sentence for a 401/403 from the manifest or data endpoint,
 * or `null` for any other error.
 *
 * A 401 means the credentials were missing or invalid, so the message says
 * which ones the endpoint wants: from the manifest's `auth` when it is known,
 * then from the response's `WWW-Authenticate`. A 403 means the server refused
 * access, so telling a signed-in user to add a token would send them the
 * wrong way; the message points at permissions instead. A generic "failed
 * to fetch" here sent people looking for a network bug when the table simply
 * had no token.
 */
export function describeAuthFailure(
  error: unknown,
  auth?: TableManifestAuth,
): string | null {
  if (
    !(error instanceof TableManifestAuthError) &&
    !(error instanceof DataTableAuthError)
  ) {
    return null;
  }
  if (error.status === 403) {
    return (
      `Access to this table was refused: ${error.url} answered 403. ` +
      "The server does not grant access to it; if the request carried credentials, " +
      "check the permissions of the account or token they belong to."
    );
  }
  const expected =
    auth?.type === "bearer"
      ? "a bearer token (Authorization: Bearer ...)"
      : auth?.type === "apiKey"
        ? `an API key in the "${auth.header}" header`
        : error.scheme
          ? `"${error.scheme}" credentials`
          : "credentials";
  return (
    `This table needs credentials: ${error.url} answered ${error.status} and expects ${expected}. ` +
    "Pass them with transport.headers (and manifestOptions.headers for the manifest), " +
    "or call the endpoint through a server-side proxy that adds them."
  );
}

/** What renders for an error when the host passed no `errorSlot`. */
function defaultErrorSlot(
  error: Error,
  auth: TableManifestAuth | undefined,
): React.ReactNode {
  const message = describeAuthFailure(error, auth);
  if (!message) return null;
  return (
    <div role="alert" className="text-muted-foreground p-4 text-sm">
      {message}
    </div>
  );
}

/**
 * The transport the remote table fetches rows with: the host's, with
 * `autoParser` over the manifest's schema as the response parser unless the
 * host gave one.
 *
 * `createDataTableQueryOptions` defaults to `superjsonParser`, which only reads
 * this library's own handlers; a plain-JSON endpoint (the Python reference
 * server, or any API that never heard of SuperJSON) failed with "Could not
 * parse the response" until the host configured a parser by hand. The remote
 * table has the schema, so it can read either encoding and revive timestamp
 * columns without being told which one it is talking to.
 */
export function withRemoteParser(
  transport: Transport<RemoteRow[], unknown> | undefined,
  schema: SchemaJSON,
): Transport<RemoteRow[], unknown> {
  if (transport?.parseResponse) return transport;
  return {
    ...transport,
    parseResponse: autoParser<RemoteRow[], unknown>(schema),
  };
}

/**
 * The manifest's `defaults.sort` and `defaults.size`, filled into the request
 * where the search state leaves them unset.
 *
 * The table already renders the default sort when the URL has none; without
 * this the rows were fetched unsorted (and at the endpoint's own page size), so
 * the header arrow and the order on screen disagreed. An explicit `sort` in
 * the URL wins, and clearing it falls back to the default — the same rule the
 * rendered sort follows.
 *
 * `size` is only filled with `fillSize` — when the table pages with its
 * default timestamp cursor, which has no page size of its own. A host-supplied
 * strategy may own `size`: `offsetPagination` sends its own and reads a page
 * shorter than it as the last one, so a smaller manifest size sent in its
 * place would end the list after the first page.
 */
export function withManifestDefaults(
  search: Record<string, unknown>,
  defaults: TableManifest["defaults"],
  { fillSize = true }: { fillSize?: boolean } = {},
): Record<string, unknown> {
  const sort = defaults?.sort;
  const size = fillSize ? defaults?.size : undefined;
  // A `field.multiSort()` state is a list, empty when unset, and takes the
  // default as a list of one.
  const sortList = Array.isArray(search.sort) ? search.sort : null;
  const addSort =
    sort &&
    (search.sort === null ||
      search.sort === undefined ||
      sortList?.length === 0);
  const addSize =
    size !== undefined && (search.size === null || search.size === undefined);
  if (!addSort && !addSize) return search;
  return {
    ...search,
    ...(addSort ? { sort: sortList ? [sort] : sort } : {}),
    ...(addSize ? { size } : {}),
  };
}

/**
 * The `sort` field of a remote table's state: several columns only when the
 * endpoint declares `capabilities.multiSort`, one otherwise.
 *
 * This is the gate. With `field.sort()` the table writes its first sorted
 * column and nothing else, so an endpoint that reads one sort is never sent
 * `?sort=a.desc,b.asc`, which it would take for one unknown column.
 */
export function remoteSortField(
  capabilities: Pick<TableManifest["capabilities"], "multiSort">,
) {
  return capabilities.multiSort ? field.multiSort() : field.sort();
}

export function DataTableRemote({
  manifestEndpoint,
  initialManifest,
  manifestOptions,
  loadingSlot,
  errorSlot,
  ...props
}: DataTableRemoteProps) {
  const query = useTableManifest(manifestEndpoint, {
    ...manifestOptions,
    ...(initialManifest ? { initialManifest } : {}),
  });

  if (query.error) {
    return (
      <>
        {errorSlot
          ? errorSlot(query.error)
          : // A revalidation that fails still has the last manifest it read.
            defaultErrorSlot(
              query.error,
              query.data?.auth ?? initialManifest?.auth,
            )}
      </>
    );
  }
  if (!query.data) {
    return <>{loadingSlot ?? null}</>;
  }

  return (
    <RemoteTable
      // A schema change resets table state rather than carrying stale
      // per-column state across it.
      key={schemaIdentity(query.data)}
      manifest={query.data}
      manifestEndpoint={manifestEndpoint}
      errorSlot={errorSlot}
      {...props}
    />
  );
}

/**
 * A cheap identity for "is this the same schema".
 *
 * Deliberately not the HTTP ETag: that covers the whole manifest, including
 * capability and action changes, and remounting on those would throw away the
 * user's sorting for no reason. Only the column set can strand table state.
 */
export function schemaIdentity(manifest: TableManifest): string {
  return manifest.schema.columns.map((column) => column.key).join("|");
}

type RemoteTableProps = Omit<
  DataTableRemoteProps,
  "initialManifest" | "manifestOptions" | "loadingSlot"
> & { manifest: TableManifest };

function RemoteTable({
  manifest,
  manifestEndpoint,
  dataEndpoint,
  transport,
  pagination,
  searchParamsSerializer,
  renderers,
  extraColumns,
  defaultColumnVisibility: visibilityOverrides,
  defaultColumnPinning,
  tableId = "remote",
  ...slots
}: RemoteTableProps) {
  const pageParamKeys = pagination?.pageParamKeys;
  const definition = React.useMemo(() => {
    const { definition: base } = createTableSchema.fromJSON(
      withoutReservedFilters(
        manifest.schema,
        (message) => console.warn(`[data-table-remote] ${message}`),
        pageParamKeys,
      ),
    );
    return renderers ? applyRenderers(base, renderers) : base;
  }, [manifest.schema, renderers, pageParamKeys]);

  const columns = React.useMemo(
    () => [...generateColumns<RemoteRow>(definition), ...(extraColumns ?? [])],
    [definition, extraColumns],
  );
  const filterFields = React.useMemo(
    () => generateFilterFields<RemoteRow>(definition),
    [definition],
  );
  const sheetFields = React.useMemo(
    () => generateSheetFields<RemoteRow>(definition),
    [definition],
  );
  const defaultColumnVisibility = React.useMemo(
    () => ({
      ...getDefaultColumnVisibility(definition),
      ...manifest.defaults?.columnVisibility,
      ...visibilityOverrides,
    }),
    [definition, manifest.defaults?.columnVisibility, visibilityOverrides],
  );

  // Spliced in before the schema is created so `defaults` cannot disagree with
  // `definition` — the same ordering the builder needs.
  //
  // `uuid` is where a row click writes the detail row when the table has a
  // select column, and `live` is the live-mode toggle. Neither is a column, so
  // neither is in the manifest, and state written to a key the URL adapter has
  // no parser for is dropped: without them the sheet never opens and a live
  // button has nothing to flip. `live` is only declared when the endpoint can
  // page backwards, which is the only way live mode gets new rows.
  //
  // Filter operators (`level:!error`, `latency:>=500`) are only read and sent
  // when the endpoint declares them: one that does not know `>=500` would
  // ignore the filter and answer with every row. Keyed by the joined names,
  // since a re-fetched manifest is a new array with the same content.
  const backwardPagination = manifest.capabilities.backwardPagination;
  const multiSort = manifest.capabilities.multiSort === true;
  const operatorsKey = (manifest.capabilities.filterOperators ?? []).join(",");
  const filterSchema = React.useMemo(
    () =>
      generateFilterSchema(
        definition,
        {
          // One sort, unless the endpoint orders by several.
          sort: remoteSortField({ multiSort }),
          uuid: field.string(),
          ...(backwardPagination
            ? { live: field.boolean().default(false) }
            : {}),
        },
        {
          operators: operatorsKey.split(",").filter(isFilterOperator),
        },
      ),
    [definition, backwardPagination, operatorsKey, multiSort],
  );

  const effectiveTransport = React.useMemo(
    () => withRemoteParser(transport, manifest.schema),
    [transport, manifest.schema],
  );

  const derivedSerializer = React.useMemo(
    () => createRemoteSearchParamsSerializer(filterSchema.definition),
    [filterSchema],
  );
  const serializer = searchParamsSerializer ?? derivedSerializer;

  const adapter = useNuqsAdapter(filterSchema.definition, { id: tableId });

  const queryOptions = React.useMemo(
    () =>
      createDataTableQueryOptions<RemoteRow[], unknown>({
        queryKeyPrefix: tableId,
        apiEndpoint: dataEndpoint ?? defaultDataEndpoint(manifestEndpoint),
        searchParamsSerializer: serializer,
        transport: effectiveTransport,
        ...(pagination ? { pagination } : {}),
      }),
    [
      tableId,
      dataEndpoint,
      manifestEndpoint,
      serializer,
      effectiveTransport,
      pagination,
    ],
  );

  return (
    <DataTableStoreProvider adapter={adapter}>
      <RemoteTableQuery
        manifest={manifest}
        columns={columns}
        filterFields={filterFields}
        sheetFields={sheetFields}
        defaultColumnVisibility={defaultColumnVisibility}
        defaultColumnPinning={defaultColumnPinning}
        filterSchema={filterSchema.definition}
        queryOptions={queryOptions}
        hasCustomPagination={pagination !== undefined}
        tableId={tableId}
        {...slots}
      />
    </DataTableStoreProvider>
  );
}

type RemoteTableQueryProps = RemoteSlots & {
  manifest: TableManifest;
  columns: ReturnType<typeof generateColumns<RemoteRow>>;
  filterFields: DataTableFilterField<RemoteRow>[];
  sheetFields: SheetField<RemoteRow>[];
  defaultColumnVisibility: Record<string, boolean>;
  defaultColumnPinning?: ColumnPinningState;
  filterSchema: SchemaDefinition;
  queryOptions: ReturnType<
    typeof createDataTableQueryOptions<RemoteRow[], unknown>
  >;
  /** A host-supplied pagination strategy, which may own `size`. */
  hasCustomPagination: boolean;
  tableId: string;
  className?: string;
  errorSlot?: (error: Error) => React.ReactNode;
};

function RemoteTableQuery({
  manifest,
  columns,
  filterFields,
  sheetFields,
  defaultColumnVisibility,
  defaultColumnPinning,
  filterSchema,
  queryOptions,
  hasCustomPagination,
  tableId,
  commandSlot,
  toolbarActions,
  chartSlot,
  sheetSlot,
  getRowClassName,
  errorSlot,
  ...slots
}: RemoteTableQueryProps) {
  const search = useFilterState<Record<string, unknown>>();
  const { capabilities } = manifest;

  const queryClient = useQueryClient();
  const requestSearch = React.useMemo(
    () =>
      withManifestDefaults(search, manifest.defaults, {
        fillSize: !hasCustomPagination,
      }),
    [search, manifest.defaults, hasCustomPagination],
  );
  // Auth failures are not retried: `createDataTableQueryOptions` layers that
  // on top of the client's retry default.
  const {
    data,
    error,
    isFetching,
    isLoading,
    fetchNextPage,
    hasNextPage,
    fetchPreviousPage,
  } = useInfiniteQuery(queryOptions(requestSearch));

  // Not the bare `refetch`: after live mode has prepended pages that restarts
  // from a "prev" cursor and wipes the list.
  const refresh = React.useCallback(
    () => refreshDataTableQuery(queryClient, queryOptions(requestSearch)),
    [queryClient, queryOptions, requestSearch],
  );

  const flatData = React.useMemo(
    () => data?.pages?.flatMap((page) => page.data ?? []) ?? [],
    [data?.pages],
  );

  // Not the last page: with `backwardPagination`, live mode prepends via
  // `fetchPreviousPage`, so the page carrying meta is not at a fixed index.
  // `getMetaPage` locates it from React Query's page params and falls back to
  // the last page when meta skipping is off.
  const metaPage = getMetaPage(data);
  const facets = capabilities.facets ? metaPage?.meta?.facets : undefined;
  const chartData = capabilities.chart ? metaPage?.meta?.chartData : undefined;

  const accessors = React.useMemo(
    () => createRowAccessors<RemoteRow>(manifest),
    [manifest],
  );

  const dynamicFilterFields = React.useMemo(
    () => applyFacets(filterFields, facets),
    [filterFields, facets],
  );

  const defaultColumnFilters = React.useMemo(
    () => toColumnFilters(search),
    [search],
  );

  const context = React.useMemo<RemoteSlotContext>(
    () => ({
      manifest,
      filterSchema,
      tableId,
      refresh,
      ...(capabilities.backwardPagination ? { fetchPreviousPage } : {}),
    }),
    [
      manifest,
      filterSchema,
      tableId,
      refresh,
      capabilities.backwardPagination,
      fetchPreviousPage,
    ],
  );
  const renderSlot = (slot: RemoteSlot | undefined) =>
    typeof slot === "function" ? slot(context) : slot;

  const hasSelectColumn = manifest.schema.columns.some(
    (column) => column.kind === "select",
  );

  // The state's own sort (one, or a list under `multiSort`), else the
  // manifest's default.
  const stateSorting = toSortList(search.sort);
  const sorting =
    stateSorting.length > 0
      ? stateSorting
      : toSortList(manifest.defaults?.sort);

  // Only auth failures replace the table: any other row error keeps the
  // previous behaviour, but a missing token is not something a retry or a
  // blank table will ever explain.
  if (error instanceof DataTableAuthError) {
    return (
      <>
        {errorSlot ? errorSlot(error) : defaultErrorSlot(error, manifest.auth)}
      </>
    );
  }

  return (
    <DataTableInfinite<RemoteRow>
      columns={columns}
      data={flatData}
      filterFields={dynamicFilterFields}
      defaultColumnFilters={defaultColumnFilters}
      defaultColumnSorting={sorting.length > 0 ? sorting : undefined}
      // Restores the open row from a shared link. Only where the selection
      // *is* the open row: with a select column the sheet reads `uuid` itself,
      // and seeding the selection would tick that row's checkbox instead.
      defaultRowSelection={
        !hasSelectColumn && typeof search.uuid === "string"
          ? { [search.uuid]: true }
          : undefined
      }
      defaultColumnVisibility={defaultColumnVisibility}
      defaultColumnPinning={defaultColumnPinning}
      // A count the server said it does not compute is left undefined rather
      // than rendered as a confident zero.
      totalRows={
        capabilities.totalRowCount ? metaPage?.meta?.totalRowCount : undefined
      }
      filterRows={
        capabilities.filterRowCount ? metaPage?.meta?.filterRowCount : undefined
      }
      totalRowsFetched={flatData.length}
      isFetching={isFetching}
      isLoading={isLoading}
      hasNextPage={hasNextPage}
      fetchNextPage={fetchNextPage}
      // Backwards paging is what live mode is built on. Without it the button
      // is not rendered at all, rather than rendered and inert.
      {...(capabilities.backwardPagination ? { fetchPreviousPage } : {})}
      getRowId={accessors.getRowId}
      {...(getRowClassName ? { getRowClassName } : {})}
      // When the server cannot facet, these fall through to the table's own
      // faceting over the rows already loaded.
      {...(capabilities.facets
        ? {
            getFacetedUniqueValues: getFacetedUniqueValues(facets),
            getFacetedMinMaxValues: getFacetedMinMaxValues(facets),
          }
        : {})}
      {...(chartData && chartSlot
        ? { chartSlot: chartSlot(chartData, manifest.chart) }
        : {})}
      {...(sheetSlot ? { sheetSlot: sheetSlot(sheetFields, context) } : {})}
      {...(commandSlot ? { commandSlot: renderSlot(commandSlot) } : {})}
      {...(toolbarActions
        ? { toolbarActions: renderSlot(toolbarActions) }
        : {})}
      tableId={tableId}
      {...slots}
    />
  );
}
