import { createDataTableQueryOptions } from "@dtf/registry/lib/data-table";
import type { ColumnSchema } from "../table-schema";
import { searchParamsSerializer, type SearchParams } from "./schema";

const options = createDataTableQueryOptions<
  ColumnSchema[],
  Record<string, unknown>
>({
  queryKeyPrefix: "example-logs",
  apiEndpoint: "/example/logs/api",
  searchParamsSerializer: searchParamsSerializer as (
    search: Record<string, unknown>,
  ) => string,
  // The route passes `_meta=false` on to the handler as `meta: false`.
  skipMetaOnPagination: true,
});

export const dataOptions = (search: SearchParams) =>
  options(search as unknown as Record<string, unknown>);
