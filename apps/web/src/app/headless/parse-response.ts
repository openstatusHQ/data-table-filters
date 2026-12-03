import {
  reviveListPayload as reviveWith,
  type InfiniteQueryResponse,
  type ResponseParser,
} from "@dtf/registry/lib/data-table";

type Row = Record<string, unknown>;
type ListPayload = InfiniteQueryResponse<Row[], unknown>;

/**
 * Turn whatever a list endpoint sent into the payload the table reads:
 * a SuperJSON string, a SuperJSON envelope object, or ordinary JSON, with
 * timestamp columns revived from the manifest's schema.
 *
 * The detection lives in the registry's transport (`reviveListPayload`), where
 * `DataTableRemote` uses it as its default parser; this page reuses it rather
 * than keeping a second copy.
 */
export function reviveListPayload(
  body: unknown,
  timestampColumns: string[],
): ListPayload {
  return reviveWith<Row[], unknown>(body, timestampColumns);
}

/** {@link reviveListPayload} as a transport parser. */
export function autoParser(
  timestampColumns: string[],
): ResponseParser<Row[], unknown> {
  return async (response) =>
    reviveListPayload(await response.json(), timestampColumns);
}
