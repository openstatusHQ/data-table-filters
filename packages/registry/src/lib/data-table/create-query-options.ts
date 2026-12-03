import type { ActionDescriptor } from "@dtf/registry/lib/actions/types";
import {
  infiniteQueryOptions,
  isServer,
  keepPreviousData,
  type InfiniteData,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type { PaginationStrategy, Transport } from "./transport";
import {
  DataTableAuthError,
  resolveUrl,
  timestampCursorPagination,
  transportFetch,
} from "./transport";
import type { BaseChartSchema, FacetMetadataSchema } from "./types";

export type InfiniteQueryMeta<TMeta = Record<string, unknown>> = {
  totalRowCount: number;
  filterRowCount: number;
  chartData: BaseChartSchema[];
  facets: Record<string, FacetMetadataSchema>;
  /**
   * What can be done to these rows. Rendered as-is by the `data-table-actions`
   * block; the server owns the list (see `createActionHandler`).
   */
  actions?: ActionDescriptor[];
  metadata?: TMeta;
};

export type InfiniteQueryResponse<TData, TMeta = unknown> = {
  data: TData;
  meta: InfiniteQueryMeta<TMeta>;
  prevCursor: number | null;
  nextCursor: number | null;
};

/**
 * Search keys that address a single row or a view mode rather than a filter.
 * They are cleared from both the request and the cache key so that opening a
 * row's sheet does not refetch the list under a new key.
 */
const DEFAULT_OMIT_KEYS = ["uuid", "live"] as const;

/**
 * What React Query carries between pages.
 *
 * The pagination strategy owns `page` and nothing else looks inside it — it may
 * be an object, a number, or an opaque token. `_meta` sits *outside* it because
 * meta skipping is a transport-level concern, not a pagination one: the same
 * flag has to work whether pages are addressed by cursor, opaque token, or
 * offset.
 */
// `any` for the same reason as `pagination` below: the strategy owns this type
// and nothing here can name it without leaking a generic through every call site.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type MetaPageParam = { page: any; _meta: boolean };

export type DataTableQueryOptionsConfig<TData, TMeta> = {
  queryKeyPrefix: string;
  apiEndpoint: string;
  /**
   * Turns search state into a query string (`?a=1`, or `""` when empty).
   *
   * Must omit a param whose value is `null` — that is how the factory clears
   * keys: omitted search keys, page-param keys in the cache key, and untouched
   * array filters (`[]` is normalized to `null`). nuqs' `createSerializer`
   * already behaves this way; a hand-rolled one that stringifies values would
   * send `key=null`.
   */
  searchParamsSerializer: (search: Record<string, unknown>) => string;
  /**
   * Append `_meta=false` to pagination requests so the API can skip recomputing
   * chart data and facets that the client already holds from the initial page.
   *
   * Opt-in, and only safe when both halves are in place:
   * 1. the route honors `_meta=false` (and still returns per-row fields — only
   *    `meta` is skippable), and
   * 2. the client reads `meta` via `getMetaPage`, not from the last page.
   *
   * @default false
   */
  skipMetaOnPagination?: boolean;
  /**
   * How to reach the endpoint: base URL, headers, credentials, and how to parse
   * the body. Omitted, it stays what it always was — same-origin `fetch` and a
   * SuperJSON payload.
   */
  transport?: Transport<TData, TMeta>;
  /**
   * How pages are addressed. Defaults to a bidirectional cursor over a
   * timestamp column, which is what a log table wants; see
   * `offsetPagination` and `opaqueCursorPagination` for endpoints that page
   * some other way.
   */
  // `any` on the page param is deliberate: the param type is existential — the
  // strategy owns it and nothing else in this config refers to it, so surfacing
  // it as a third generic would force every call site that names `TData` and
  // `TMeta` to name it too, just to keep the default.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  pagination?: PaginationStrategy<any>;
  /** Extra search keys to clear from the request and the cache key. */
  omitKeys?: readonly string[];
  /** Overrides merged into the generated `infiniteQueryOptions`. */
  queryOptions?: {
    staleTime?: number;
    gcTime?: number;
    refetchOnWindowFocus?: boolean;
    /**
     * Replaces the default retry policy outright. The default is the
     * `QueryClient`'s own retry setting, except that a `DataTableAuthError`
     * (401/403) is never retried — see {@link retryUnlessAuthError}.
     */
    retry?: number | boolean;
  };
};

type RetrySetting =
  | boolean
  | number
  | ((failureCount: number, error: Error) => boolean);

/**
 * Decide a retry the way React Query would with `base`, except that an auth
 * failure is never retried: the same request with the same credentials gets
 * the same 401 or 403, so retrying only delays the message by the backoff
 * (about seven seconds over React Query's default three attempts).
 *
 * `base` undefined means React Query's built-in default: three retries in the
 * browser, none on the server.
 */
export function retryUnlessAuthError(
  base: RetrySetting | undefined,
  failureCount: number,
  error: Error,
): boolean {
  if (error instanceof DataTableAuthError) return false;
  const retry = base ?? (isServer ? 0 : 3);
  if (typeof retry === "function") return retry(failureCount, error);
  return typeof retry === "number" ? failureCount < retry : retry;
}

/**
 * Factory for creating infinite query options for data tables.
 *
 * Parametrizes the query key prefix, endpoint, serializer, transport, and
 * pagination — everything else (caching, the stable key, page-param plumbing)
 * is shared.
 */
export function createDataTableQueryOptions<TData, TMeta>(
  config: DataTableQueryOptionsConfig<TData, TMeta>,
) {
  const pagination = config.pagination ?? timestampCursorPagination();
  // Both the request and the cache key drop these. Kept as a plain object so
  // spreading it cannot be reordered into a no-op by a later key.
  const cleared: Record<string, null> = {};
  for (const key of [...DEFAULT_OMIT_KEYS, ...(config.omitKeys ?? [])]) {
    cleared[key] = null;
  }

  return (search: Record<string, unknown>) => {
    const initialPageParam: MetaPageParam = {
      page: pagination.getInitialPageParam(search),
      _meta: true,
    };

    // Normalize empty arrays to null. nuqs serializes `[]` as `key=` rather
    // than dropping it, which splits the cache key from an unset filter and
    // pads every request with one empty param per untouched filter.
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(search)) {
      if (Array.isArray(value) && value.length === 0) {
        normalized[key] = null;
      } else {
        normalized[key] = value;
      }
    }

    const stableKey = config.searchParamsSerializer({
      ...normalized,
      ...cleared,
      // The page param is not part of the identity of the list — every page of
      // one filter state belongs under one key.
      ...Object.fromEntries(pagination.pageParamKeys.map((key) => [key, null])),
    });

    // The client's own retry default, read when a page is fetched: a
    // `setQueryDefaults` entry for this key first, then the global default.
    // The retry callback below has no access to the client, and the queryFn
    // always runs before it is consulted, so this is how the auth exclusion
    // layers on top of whatever the app configured instead of replacing it
    // with a fixed count. Scoped to this options object, i.e. one query.
    let clientRetry: RetrySetting | undefined;

    return infiniteQueryOptions({
      queryKey: [config.queryKeyPrefix, stableKey],
      queryFn: async ({ pageParam, signal, client }) => {
        clientRetry = (client?.getQueryDefaults([
          config.queryKeyPrefix,
          stableKey,
        ]).retry ?? client?.getDefaultOptions().queries?.retry) as
          | RetrySetting
          | undefined;
        const serialize = config.searchParamsSerializer({
          ...pagination.applyPageParam(normalized, pageParam.page),
          ...cleared,
        });

        // Appended after serialization on purpose: `_meta` is a transport-level
        // control param, not part of any consumer's search-param schema. Routing
        // it through the serializer would either pollute every consumer's parser
        // contract or be silently dropped by an allow-list serializer.
        const url = resolveUrl(
          config.transport,
          `${config.apiEndpoint}${serialize}`,
        );
        const skipMeta = config.skipMetaOnPagination && !pageParam._meta;

        return transportFetch<TData, TMeta>(
          skipMeta ? `${url}${url.includes("?") ? "&" : "?"}_meta=false` : url,
          config.transport,
          { signal },
        );
      },
      initialPageParam,
      getPreviousPageParam: (firstPage, _allPages, firstPageParam) => {
        const page = pagination.getPreviousPageParam(
          firstPage,
          firstPageParam.page,
        );
        return page === null ? null : { page, _meta: false };
      },
      getNextPageParam: (lastPage, _allPages, lastPageParam) => {
        const page = pagination.getNextPageParam(lastPage, lastPageParam.page);
        return page === null ? null : { page, _meta: false };
      },
      refetchOnWindowFocus: config.queryOptions?.refetchOnWindowFocus ?? false,
      placeholderData: keepPreviousData,
      staleTime: config.queryOptions?.staleTime ?? 1000 * 60 * 5,
      ...(config.queryOptions?.gcTime !== undefined
        ? { gcTime: config.queryOptions.gcTime }
        : {}),
      retry:
        config.queryOptions?.retry ??
        ((failureCount: number, error: Error) =>
          retryUnlessAuthError(clientRetry, failureCount, error)),
    });
  };
}

/**
 * The page whose `meta` is populated.
 *
 * With `skipMetaOnPagination`, only the page fetched with `_meta: true` carries
 * chart data, facets and metadata — and it is not always index 0, because
 * `fetchPreviousPage` (live mode) prepends pages. React Query keeps `pageParams`
 * aligned with `pages`, so the flag on the page param identifies it exactly.
 * Inferring it from the payload instead (e.g. "the page whose chartData is
 * non-empty") misfires whenever a filter legitimately matches nothing.
 *
 * Falls back to the last page, which is the correct answer when meta skipping is
 * off and every page carries the same meta.
 */
export function getMetaPage<TData, TMeta>(
  data:
    | { pages: InfiniteQueryResponse<TData, TMeta>[]; pageParams: unknown[] }
    | undefined,
): InfiniteQueryResponse<TData, TMeta> | undefined {
  if (!data?.pages?.length) return undefined;
  const index = data.pageParams.findIndex(
    (param) => (param as { _meta?: boolean } | null)?._meta,
  );
  return data.pages[index] ?? data.pages[data.pages.length - 1];
}

/**
 * The cache shape a refresh can start from.
 *
 * React Query refetches an infinite query by re-requesting `pageParams[0]` and
 * walking forward from there for as many pages as were loaded. That is only a
 * refresh when `pageParams[0]` is the initial page — and after live mode has
 * prepended backward pages it is not: the first param is a "prev" cursor with
 * `_meta: false`, and a prepended page is empty more often than not. Refetching
 * from it fetches the few rows newer than the latest live tick (or none), finds
 * no next cursor, stops, and replaces the whole list with that one page: every
 * row and the chart vanish, the facets lose their counts, and the footer
 * reports "no more data".
 *
 * This drops the prepended pages and replaces the first param with a fresh
 * initial one, so the refetch starts at `initialPageParam` (now, with meta)
 * and loads the same number of pages forward. The remaining pages are kept so
 * the rows stay on screen until the new data lands.
 *
 * Also fixes a plain refresh without live mode: the stored initial param
 * carries the cursor captured on first load, so refetching from it never
 * surfaced rows newer than that load.
 *
 * Returns `undefined` for an empty cache so `setQueryData` leaves it alone.
 */
export function resetPagesForRefresh<
  TPage,
  TPageParam extends Pick<MetaPageParam, "_meta">,
>(
  data: InfiniteData<TPage, TPageParam> | undefined,
  initialPageParam: TPageParam,
): InfiniteData<TPage, TPageParam> | undefined {
  if (!data?.pages?.length) return undefined;
  const index = Math.max(
    0,
    data.pageParams.findIndex((param) => param?._meta),
  );
  return {
    pages: data.pages.slice(index),
    pageParams: [initialPageParam, ...data.pageParams.slice(index + 1)],
  };
}

/**
 * Refresh a data table list from "now".
 *
 * Use this in place of the bare `refetch` returned by `useInfiniteQuery`; see
 * {@link resetPagesForRefresh} for why the bare one breaks after live mode.
 * Pass the options freshly built from the current search so the initial page
 * param carries the current time rather than the one captured on first load.
 *
 * The page param must carry `_meta: true` — that flag is what marks the page
 * whose chart data and facets the client reads (`getMetaPage`) and what the
 * reset uses to find where the fresh list starts. Options built with
 * `createDataTableQueryOptions` always do; anything else is rejected up front
 * rather than left to refetch a list with no meta on it.
 */
export function refreshDataTableQuery<
  TPageParam extends Pick<MetaPageParam, "_meta">,
>(
  queryClient: QueryClient,
  options: { queryKey: QueryKey; initialPageParam: TPageParam },
): Promise<void> {
  if (options.initialPageParam._meta !== true) {
    throw new Error(
      "refreshDataTableQuery: `initialPageParam` must carry `_meta: true`; build the options with `createDataTableQueryOptions`.",
    );
  }
  queryClient.setQueryData<InfiniteData<unknown, TPageParam>>(
    options.queryKey,
    (old) => resetPagesForRefresh(old, options.initialPageParam),
  );
  return queryClient.refetchQueries({
    queryKey: options.queryKey,
    exact: true,
  });
}
