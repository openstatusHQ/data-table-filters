import type { FacetMetadataSchema } from "@dtf/registry/lib/data-table/types";
import type {
  InferSchemaType,
  SchemaDefinition,
} from "@dtf/registry/lib/store/schema";

export interface GetDataOptions<T extends SchemaDefinition> {
  filters: Partial<InferSchemaType<T>>;
}

export interface GetDataResult<R = Record<string, unknown>> {
  rows: R[];
  total: number;
  facets?: Record<string, FacetMetadataSchema>;
}

export interface TableMCPConfig<
  T extends SchemaDefinition,
  R = Record<string, unknown>,
> {
  schema: T;
  getData: (options: GetDataOptions<T>) => Promise<GetDataResult<R>>;
  description: string;
  name?: string;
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
   * How long the parsed manifest is kept in module memory. Defaults to five
   * minutes; `0` fetches it on every request.
   */
  manifestTtlMs?: number;
  /** Called with anything the manifest parser dropped. */
  onWarning?: (message: string) => void;
  /** Swappable `fetch`, for tests and runtimes that wrap it. */
  fetch?: typeof fetch;
}
