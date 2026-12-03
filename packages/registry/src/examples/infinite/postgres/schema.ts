import {
  createNuqsSearchParams,
  type inferParserType,
} from "@dtf/registry/lib/store/adapters/nuqs/server";
import { field } from "@dtf/registry/lib/store/schema";
import { generateFilterSchema } from "@dtf/registry/lib/table-schema";
import { tableSchema } from "../table-schema";

const DIRECTIONS = ["prev", "next"] as const;

/**
 * The example's URL state plus `live`: while it is on, the table polls for
 * rows newer than the newest one it has.
 */
export const filterSchema = generateFilterSchema(tableSchema.definition, {
  sort: field.sort(),
  uuid: field.string(),
  size: field.number().default(40),
  direction: field.stringLiteral(DIRECTIONS).default("next"),
  cursor: field.timestamp(),
  live: field.boolean().default(false),
});

export type FilterState = typeof filterSchema._type;

export const { searchParamsCache, searchParamsSerializer, searchParamsParser } =
  createNuqsSearchParams(filterSchema.definition);

export type SearchParams = inferParserType<typeof searchParamsParser>;
