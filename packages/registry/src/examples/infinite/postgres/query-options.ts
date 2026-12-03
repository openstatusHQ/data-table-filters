import { createDataTableQueryOptions } from "@dtf/registry/lib/data-table";
import type { ColumnSchema } from "../table-schema";
import { searchParamsSerializer, type SearchParams } from "./schema";

const options = createDataTableQueryOptions<
  ColumnSchema[],
  Record<string, unknown>
>({
  queryKeyPrefix: "example-postgres",
  apiEndpoint: "/example/postgres/api",
  searchParamsSerializer: searchParamsSerializer as (
    search: Record<string, unknown>,
  ) => string,
  // The route skips the chart query for `_meta=false`.
  skipMetaOnPagination: true,
});

export const dataOptions = (search: SearchParams) =>
  options(search as unknown as Record<string, unknown>);
