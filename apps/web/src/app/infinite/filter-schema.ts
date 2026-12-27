import { FILTER_OPERATORS } from "@dtf/registry/lib/delimiters";
import { field } from "@dtf/registry/lib/store/schema";
import { generateFilterSchema } from "@dtf/registry/lib/table-schema/generators/filter-schema";
import { tableSchema } from "./table-schema";

const DIRECTIONS = ["prev", "next"] as const;

export const filterSchema = generateFilterSchema(
  tableSchema.definition,
  {
    // Sorting, on several columns: Shift+click a second header and the URL
    // reads `?sort=latency.desc,date.asc`. The route orders by every entry
    // (`sortData`); against an API that reads one sort, keep `field.sort()`.
    sort: field.multiSort(),
    // Selection
    uuid: field.string(),
    // Live mode
    live: field.boolean().default(false),
    // Pagination
    size: field.number().default(40),
    direction: field.stringLiteral(DIRECTIONS).default("next"),
    cursor: field.timestamp(), // null = "now" (handled in query-options)
  },
  // Filter operators: `level:!error`, `host:=api.acme-shop.com`,
  // `latency:>=500`. The route answers from `filters.apply`, which reads them.
  { operators: FILTER_OPERATORS },
);

export type FilterState = typeof filterSchema._type;
