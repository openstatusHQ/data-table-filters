import { REQUEST_PARAMS } from "@dtf/registry/lib/data-table/contract";
import { isOperatorValue } from "@dtf/registry/lib/delimiters";
import {
  parseState,
  serializeState,
  type FieldConfig,
  type SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
import type { z } from "zod";

/**
 * Shared views: a link to the page where a person sees the table with the
 * same filters an agent queried, and the way back from such a link to
 * filters.
 *
 * The page keeps its filter state in the URL with the same encoding the list
 * endpoint reads, so a view link is the page's URL plus the serialized
 * filters. Nothing is ever fetched from a link: reading one only parses its
 * query string.
 */

/**
 * Request parameters that page through a result. They are not part of what a
 * person is looking at, so they never go into a link or come out of one.
 */
const PAGING_PARAMS = new Set<string>([
  REQUEST_PARAMS.cursor,
  REQUEST_PARAMS.direction,
  REQUEST_PARAMS.size,
]);

const MAX_LINK_LENGTH = 4096;

/** A view link that cannot be used. The message is safe to show an agent. */
export class ViewLinkError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ViewLinkError";
  }
}

/**
 * Check a configured `viewUrl` once, when the handler is created. A link an
 * agent hands to a person has to work outside the app, so it must be absolute.
 */
export function parseViewUrlOption(viewUrl: string): URL {
  let url: URL;
  try {
    url = new URL(viewUrl);
  } catch {
    throw new Error(
      `viewUrl must be an absolute URL such as "https://app.example.com/logs", got "${viewUrl}"`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error(`viewUrl must be an http(s) URL, got "${viewUrl}"`);
  }
  // The URL goes into every result an agent sees. The message leaves the
  // value out for the same reason.
  if (url.username || url.password) {
    throw new Error(
      "viewUrl must not contain a username or password: it is included in every tool result",
    );
  }
  return url;
}

/**
 * The link that opens `base` with `filters` applied. Parameters already on
 * `base` are kept (a page may need one to pick the table). A filter whose
 * name is taken by one of them cannot be put in a link and is left out.
 * Returns `undefined` when the link would be too long to read back.
 */
export function buildViewUrl(
  base: URL,
  schema: SchemaDefinition,
  filters: Record<string, unknown>,
): string | undefined {
  const url = new URL(base.href);
  const serialized = serializeState(schema, filters);
  for (const [key, value] of Object.entries(serialized)) {
    if (PAGING_PARAMS.has(key)) continue;
    // The page's own parameter wins: overwriting it would point the link at
    // something else, and `parseViewLink` would then refuse the link.
    if (base.searchParams.has(key)) continue;
    url.searchParams.set(key, value);
  }
  // A link `parseViewLink` would refuse is not worth handing out.
  return url.href.length > MAX_LINK_LENGTH ? undefined : url.href;
}

function samePath(a: URL, b: URL): boolean {
  const trim = (path: string) => path.replace(/\/+$/, "");
  return a.origin === b.origin && trim(a.pathname) === trim(b.pathname);
}

/**
 * Read the filters out of a view link.
 *
 * Accepts a full link or just its query string (`?level=error`). A full link
 * has to point at the configured page, and agree with it on any parameter the
 * page itself carries: a link to some other table would otherwise be read as
 * if it were this one. A bare query string names no page, so there is nothing
 * to check it against: it is read as filters for this table. Either way, a
 * parameter the page itself carries is never read as a filter.
 */
export function parseViewLink(
  link: string,
  base: URL,
  schema: SchemaDefinition,
): Record<string, unknown> {
  const value = link.trim();
  if (!value) throw new ViewLinkError("The view link is empty.");
  if (value.length > MAX_LINK_LENGTH) {
    throw new ViewLinkError("The view link is too long.");
  }

  let params: URLSearchParams;
  if (value.startsWith("?")) {
    params = new URLSearchParams(value);
  } else {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      throw new ViewLinkError(
        "The view link is not a URL. Pass the full link, or its query string starting with `?`.",
      );
    }
    const expected = `${base.origin}${base.pathname}`;
    if (!samePath(url, base)) {
      throw new ViewLinkError(
        `That link is not a view of this table. Views of this table start with ${expected}`,
      );
    }
    for (const [key, required] of base.searchParams) {
      if (url.searchParams.get(key) !== required) {
        throw new ViewLinkError(
          `That link is not a view of this table. Views of this table start with ${base.href}`,
        );
      }
    }
    params = url.searchParams;
  }

  const stringMap: Record<string, string> = {};
  for (const key of Object.keys(schema)) {
    if (PAGING_PARAMS.has(key)) continue;
    if (base.searchParams.has(key)) continue;
    const raw = params.get(key);
    if (raw !== null) stringMap[key] = raw;
  }
  return parseState(schema, stringMap) as Record<string, unknown>;
}

/**
 * Typed filter state → the JSON an agent passes as `filters`. The inverse of
 * `deserializeFilters`: only timestamps change (Date → Unix ms). Paging
 * parameters, empty values and unknown keys are left out.
 */
export function filtersToToolInput(
  schema: SchemaDefinition,
  filters: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    if (PAGING_PARAMS.has(key)) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    const fieldBuilder = schema[key];
    if (!fieldBuilder) continue;
    result[key] = toToolValue(fieldBuilder._config, value);
  }
  return result;
}

function toToolValue(config: FieldConfig<unknown>, value: unknown): unknown {
  if (value instanceof Date) return value.getTime();
  if (isOperatorValue(value)) {
    return {
      operator: value.operator,
      value: toToolValue(config, value.value),
    };
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      config.itemConfig ? toToolValue(config.itemConfig, item) : item,
    );
  }
  return value;
}

/**
 * The `filters` a call with a `view` link runs with: the link's filters, with
 * whatever the call passed in `filters` laid over them, checked against the
 * tool's own input schema so a link cannot ask for more than a call could.
 */
export function mergeViewFilters(
  view: string,
  rawFilters: Record<string, unknown> | undefined,
  base: URL,
  schema: SchemaDefinition,
  filtersZod: z.ZodTypeAny,
): Record<string, unknown> {
  const fromLink = filtersToToolInput(
    schema,
    parseViewLink(view, base, schema),
  );
  const explicit = Object.fromEntries(
    Object.entries(rawFilters ?? {}).filter(
      ([, value]) => value !== undefined && value !== null,
    ),
  );
  const parsed = filtersZod.safeParse({ ...fromLink, ...explicit });
  if (!parsed.success) {
    // Only the column name is passed on: it is in the tool's own schema, and
    // the rest of a Zod message can quote the value.
    const column = parsed.error.issues[0]?.path[0];
    const where =
      typeof column === "string" && Object.hasOwn(schema, column)
        ? ` (\`${column}\`)`
        : "";
    throw new ViewLinkError(
      `The link's filters do not fit this table${where}. Query with \`filters\` instead.`,
    );
  }
  return parsed.data as Record<string, unknown>;
}

/** Appended to a tool description when a `viewUrl` is configured. */
export const VIEW_DESCRIPTION =
  "Each result has a `viewUrl`: a link that opens this exact filtered view for a person. Pass a link someone shares as `view` to query what they are looking at.";

/** The `view` parameter's description. */
export const VIEW_PARAM_DESCRIPTION =
  "A link to a view of this table: a `viewUrl` from an earlier result, or one a person shares. Its filters and sort are applied; a value in `filters` replaces the link's for that column, and `[]` removes the link's filter on an array column. To drop every filter the link has, query with `filters` alone.";
