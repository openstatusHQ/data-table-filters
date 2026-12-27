import type { ActionDescriptor } from "@dtf/registry/lib/actions/types";
import { sanitizeActionDescriptors } from "@dtf/registry/lib/actions/validate";
import type { ActionValidationOptions } from "@dtf/registry/lib/actions/validate";
import {
  ARRAY_DELIMITER,
  FILTER_OPERATORS,
  isFilterOperator,
  type FilterOperator,
} from "@dtf/registry/lib/delimiters";
import { migrateSchemaJSON } from "./serialize";
import type { SchemaJSON } from "./types";

/**
 * The table manifest — what an endpoint says about itself.
 *
 * This is the missing half of the headless story. The schema was already
 * serializable, but every consumer built it locally from TypeScript, so
 * "point the table at a URL" was never actually possible. A manifest is that
 * URL's answer: the schema, which column identifies a row, what the server can
 * and cannot compute, and what may be done to a row.
 *
 * It is fetched over the network from a server the app may not own, so
 * `parseTableManifest` treats every field as untrusted and bounded.
 */

/**
 * The manifest spec version, as semver. It versions both the manifest's shape
 * and the list endpoint's wire contract (`lib/data-table/contract.ts`).
 *
 * Every published version has its own immutable JSON Schema file, served at
 * `https://data-table.openstatus.dev/schema/table-manifest.v<version>.json`.
 * Patch is a clarification, minor is additive, major is breaking; while the
 * major is `0`, a minor bump may break and patch carries additive changes too.
 * See {@link isSupportedManifestVersion} for what this build reads,
 * {@link lowestManifestVersion} for the version a manifest built here carries,
 * and `apps/web/public/schema/README.md` for how a version is released.
 */
export const TABLE_MANIFEST_VERSION = "0.1.0";

/**
 * What manifests carried before the version became semver: the number `1`.
 * The shape is that of `0.0.1`, and it is read as one.
 */
export const LEGACY_TABLE_MANIFEST_VERSION = 1;

type Semver = { major: number; minor: number; patch: number };

/**
 * The most digits a version component may have. A manifest's `version` comes
 * from an untrusted endpoint and its components are compared as numbers, so
 * the cap keeps each one an exact integer (9 digits is far below 2^53) and the
 * match cheap. It is part of the spec's version format, not an implementation
 * detail: see `apps/web/public/schema/README.md`.
 */
export const MAX_SEMVER_COMPONENT_DIGITS = 9;

/** Plain `MAJOR.MINOR.PATCH`: no leading zeros, no pre-release, no build. */
const SEMVER_COMPONENT = `(0|[1-9]\\d{0,${MAX_SEMVER_COMPONENT_DIGITS - 1}})`;
const SEMVER = new RegExp(
  `^${SEMVER_COMPONENT}\\.${SEMVER_COMPONENT}\\.${SEMVER_COMPONENT}$`,
);

/**
 * `"1.2.3"` → `{ major: 1, minor: 2, patch: 3 }`; anything else → `null`.
 *
 * Accepts plain `MAJOR.MINOR.PATCH` only: no leading zeros, no pre-release or
 * build suffix, and at most {@link MAX_SEMVER_COMPONENT_DIGITS} (9) digits per
 * component, so `"999999999.0.0"` parses and `"1000000000.0.0"` does not.
 */
export function parseSemver(value: unknown): Semver | null {
  if (typeof value !== "string") return null;
  const match = SEMVER.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * True when a client built for spec `current` can read a manifest that says
 * it is `version`.
 *
 * Same major, since within a major every change is additive and unknown fields
 * are ignored. While the major is `0` a minor bump may break, so a NEWER
 * version must also share the minor: a `0.1.0` client reads `0.1.9` but not
 * `0.2.0`. An OLDER version within the major is always read (a breaking 0.x
 * minor comes with a migration step in `parseTableManifest`), so every
 * published version within the current major stays readable. A version that
 * is not plain semver is never supported. The legacy number `1` and a missing
 * version are `parseTableManifest`'s concern, not this rule's.
 */
export function isSupportedManifestVersion(
  version: unknown,
  current: string = TABLE_MANIFEST_VERSION,
): boolean {
  const theirs = parseSemver(version);
  const ours = parseSemver(current);
  if (!theirs || !ours) return false;
  if (theirs.major !== ours.major) return false;
  return ours.major !== 0 || theirs.minor <= ours.minor;
}

/** The versions {@link isSupportedManifestVersion} accepts, for messages. */
export function describeSupportedManifestVersions(
  current: string = TABLE_MANIFEST_VERSION,
): string {
  const ours = parseSemver(current);
  if (!ours) return current;
  if (ours.major !== 0) return `${ours.major}.x.x`;
  return ours.minor === 0 ? "0.0.x" : `0.0.x to 0.${ours.minor}.x`;
}

/** Where the JSON Schema for {@link TABLE_MANIFEST_VERSION} is published. */
export const TABLE_MANIFEST_SCHEMA_URL =
  "https://data-table.openstatus.dev/schema/table-manifest.v0.1.0.json";

/**
 * The version `createTableManifest` stamps: the lowest published one that can
 * express the manifest, not the newest one this build knows.
 *
 * An endpoint is upgraded independently of its clients, and a `0.0.x` client
 * refuses a `0.1.0` manifest outright (see {@link isSupportedManifestVersion}).
 * Stamping every manifest `0.1.0` would blank each installed table the moment
 * its endpoint updated this package, for a manifest that says nothing new. So
 * a manifest only carries `0.1.0` when it declares what `0.1.0` added: a
 * filter operator or `multiSort`.
 *
 * A breaking spec version adds its own condition here.
 */
export function lowestManifestVersion(
  capabilities: Pick<TableCapabilities, "filterOperators" | "multiSort">,
): string {
  const uses010 =
    (capabilities.filterOperators?.length ?? 0) > 0 ||
    capabilities.multiSort === true;
  return uses010 ? TABLE_MANIFEST_VERSION : "0.0.1";
}

/**
 * What the endpoint can compute.
 *
 * The client used to assume all of it. An endpoint that cannot group facets or
 * count matching rows had no way to say so, and the UI had no way to degrade —
 * it simply rendered empty filters and a blank count. Each flag here is a thing
 * the table will stop asking for, or compute on the client instead.
 */
export type TableCapabilities = {
  /** `meta.facets` is populated. When false, facet counts come from loaded rows. */
  facets: boolean;
  /**
   * The columns the server can facet, when it can only do some. Omitted means
   * "every filterable column".
   */
  facetedColumns?: readonly string[];
  /** `meta.totalRowCount` is meaningful. */
  totalRowCount: boolean;
  /** `meta.filterRowCount` is meaningful. */
  filterRowCount: boolean;
  /** `meta.chartData` is populated. When false, the chart slot is not rendered. */
  chart: boolean;
  /** `prevCursor` is honoured — the precondition for live mode. */
  backwardPagination: boolean;
  /** `meta.actions` and the per-row `_actions` stamp are populated. */
  actions: boolean;
  /**
   * The filter operators the list endpoint understands (spec 0.1.0), as
   * prefixes on a query value: `?level=!error`, `?latency=>=500`. Omitted
   * means none, and the table then neither parses nor sends one: an endpoint
   * that does not know `>=500` would ignore the filter and answer with every
   * row.
   */
  filterOperators?: readonly FilterOperator[];
  /**
   * The list endpoint orders by several columns (spec 0.1.0):
   * `?sort=latency.desc,date.asc`, a comma-separated list with the primary
   * sort first. Omitted or false means one sort only, and the table then sends
   * the first sorted column alone, as `?sort=latency.desc`: an endpoint that
   * does not split the list would read it as one unknown column and not sort
   * at all. A single sort is written the same either way.
   *
   * Not available when a sortable column key contains `,`, which the list
   * could not carry.
   */
  multiSort?: boolean;
};

/**
 * The conservative reading of an endpoint that said nothing.
 *
 * Everything optional is off: a table that renders no chart against a server
 * that has one is a missing feature, while a table that renders a chart against
 * a server that has none is a broken screen.
 */
export const DEFAULT_CAPABILITIES: TableCapabilities = {
  facets: false,
  totalRowCount: false,
  filterRowCount: false,
  chart: false,
  backwardPagination: false,
  actions: false,
};

/**
 * How the timeline chart is drawn.
 *
 * `meta.chartData` is `{ timestamp, [series]: number }[]`, and until now which
 * column it bucketed, which series it carried, and what colour each series took
 * were all decided in app code. A table pointed at an endpoint has none of that,
 * so the endpoint states it.
 */
export type TableChartConfig = {
  /** The timestamp column the buckets are over. Must be a column in the schema. */
  columnKey: string;
  /** The numeric series in each point, in stacking order. */
  series: { key: string; label?: string; color?: string }[];
  /** Bucket width in milliseconds, when the endpoint has a fixed one. */
  intervalMs?: number;
};

export type TableManifestDefaults = {
  sort?: { id: string; desc: boolean };
  size?: number;
  columnVisibility?: Record<string, boolean>;
};

/**
 * What the data endpoint needs from the caller, by scheme. Never a secret.
 *
 * A table pointed at an endpoint that wants a token used to fail with a
 * generic fetch error and no hint of why. Declaring the scheme lets the client
 * say "this table needs a bearer token" instead. Absent means `none`.
 */
export type TableManifestAuth =
  | { type: "none" }
  | { type: "bearer" }
  | { type: "apiKey"; header: string };

/** An HTTP header field name: an RFC 9110 token. */
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** True for a string that can be sent as an HTTP header name. */
export function isValidHeaderName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MANIFEST_LIMITS.maxHeaderNameLength &&
    HEADER_NAME.test(value)
  );
}

export type TableManifest = {
  version: string;
  schema: SchemaJSON;
  /**
   * The column that identifies a row on the wire.
   *
   * Actions key rows by it and the sheet resolves the open row through it. It
   * used to be a closure written by hand at each call site
   * (`getRowId={(row) => row.uuid}`), which is exactly the kind of thing a
   * pointed-at table cannot supply.
   */
  primaryKey: string;
  /**
   * A human name for a row, as a template over column keys:
   * `"{method} {pathname}"`. Used for accessible labels, never for identity.
   */
  rowLabel?: string;
  capabilities: TableCapabilities;
  /** Present when `capabilities.chart` is true. */
  chart?: TableChartConfig;
  actions?: ActionDescriptor[];
  defaults?: TableManifestDefaults;
  /** What the data endpoint needs. Absent means no credentials. */
  auth?: TableManifestAuth;
};

/**
 * Build a manifest from a table schema.
 *
 * The server side of the contract. `createTableSchema(...)` already produces
 * the `SchemaJSON`; this names the row identity and states what the endpoint
 * can actually compute, which are the two things the schema alone never said.
 */
export function createTableManifest(config: {
  schema: { toJSON(): SchemaJSON } | SchemaJSON;
  primaryKey: string;
  rowLabel?: string;
  capabilities?: Partial<TableCapabilities>;
  chart?: TableChartConfig;
  actions?: ActionDescriptor[];
  defaults?: TableManifestDefaults;
  auth?: TableManifestAuth;
}): TableManifest {
  const schema =
    "toJSON" in config.schema ? config.schema.toJSON() : config.schema;

  if (!schema.columns.some((column) => column.key === config.primaryKey)) {
    // Caught here rather than at the client, which would only be able to blank
    // the table and say the endpoint was wrong.
    throw new TableManifestError(
      `primaryKey ${JSON.stringify(config.primaryKey)} is not a column in the schema`,
    );
  }

  if (config.capabilities?.multiSort) {
    const unlistable = unlistableSortKeys(schema.columns);
    if (unlistable.length > 0) {
      // `?sort=a,b.desc,c.asc` cannot say whether `a,b` is one column or two.
      throw new TableManifestError(
        `capabilities.multiSort needs sortable column keys without ${JSON.stringify(ARRAY_DELIMITER)}: ${unlistable.map((key) => JSON.stringify(key)).join(", ")}`,
      );
    }
  }

  const capabilities: TableCapabilities = {
    ...DEFAULT_CAPABILITIES,
    ...config.capabilities,
    ...(config.capabilities?.filterOperators
      ? { filterOperators: checkOperators(config.capabilities.filterOperators) }
      : {}),
  };

  return {
    version: lowestManifestVersion(capabilities),
    schema,
    primaryKey: config.primaryKey,
    ...(config.rowLabel ? { rowLabel: config.rowLabel } : {}),
    capabilities,
    ...(config.chart ? { chart: config.chart } : {}),
    ...(config.actions?.length ? { actions: config.actions } : {}),
    ...(config.defaults ? { defaults: config.defaults } : {}),
    ...(config.auth ? { auth: checkAuth(config.auth) } : {}),
  };
}

/**
 * The sortable column keys a sort list cannot carry: the ones containing the
 * list delimiter.
 */
function unlistableSortKeys(
  columns: readonly { key: string; sortable?: boolean }[],
): string[] {
  return columns
    .filter((column) => column.sortable && column.key.includes(ARRAY_DELIMITER))
    .map((column) => column.key);
}

/**
 * Server-side check: the declared operators without repeats. A name the spec
 * does not have is a bug in the server, and one the published schema refuses.
 */
function checkOperators(operators: readonly string[]): FilterOperator[] {
  const unknown = operators.filter((name) => !isFilterOperator(name));
  if (unknown.length > 0) {
    throw new TableManifestError(
      `capabilities.filterOperators names ${unknown.map((name) => JSON.stringify(name)).join(", ")}, which is not a filter operator. The operators are: ${FILTER_OPERATORS.join(", ")}`,
    );
  }
  return [...new Set(operators.filter(isFilterOperator))];
}

/** Server-side check: a header no client can send is a bug in the server. */
function checkAuth(auth: TableManifestAuth): TableManifestAuth {
  if (auth.type === "apiKey" && !isValidHeaderName(auth.header)) {
    throw new TableManifestError(
      `auth.header ${JSON.stringify(auth.header)} is not a valid HTTP header name`,
    );
  }
  return auth;
}

// ── Bounds ──────────────────────────────────────────────────────────────────

/**
 * Caps on an incoming manifest.
 *
 * A remote schema drives column generation, filter rendering and URL state, so
 * an unbounded one is a way to hang the tab. These are deliberately far above
 * any real table.
 */
export const MANIFEST_LIMITS = {
  maxColumns: 200,
  maxKeyLength: 200,
  maxLabelLength: 500,
  maxActions: 50,
  maxHeaderNameLength: 100,
} as const;

/**
 * Path segments that reach an object's prototype rather than its own data.
 *
 * Column keys are server-authored. `definition[key] = builder` with a
 * `"__proto__"` key does not add an own property — it reassigns the object's
 * prototype, so the column silently vanishes from every `Object.keys` consumer
 * with none of the warnings every other rejected input here produces. As a
 * `primaryKey` it is worse: `getRowId` returns `"[object Object]"` for every
 * row, collapsing selection and bulk actions onto a single id.
 */
const RESERVED_SEGMENTS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

/** True when every segment of a dotted key addresses own data. */
export function isSafeColumnKey(key: string): boolean {
  return key.split(".").every((segment) => !RESERVED_SEGMENTS.has(segment));
}

export class TableManifestError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "TableManifestError";
  }
}

/**
 * The manifest endpoint answered 401 (credentials missing or invalid) or 403
 * (access refused, whether or not credentials were sent). Distinct from {@link TableManifestError}'s other failures so a
 * client can say "this table needs credentials" rather than "failed to load".
 */
export class TableManifestAuthError extends TableManifestError {
  readonly status: number;
  readonly url: string;
  /** The first scheme in `WWW-Authenticate` (`"Bearer"`), when one was sent. */
  readonly scheme?: string;

  constructor(args: { status: number; url: string; scheme?: string }) {
    super(
      args.status === 403
        ? `The table manifest at ${args.url} refused the request (403): the server does not grant access to it`
        : `The table manifest at ${args.url} needs credentials (${args.status}${args.scheme ? `, ${args.scheme}` : ""})`,
    );
    this.name = "TableManifestAuthError";
    this.status = args.status;
    this.url = args.url;
    if (args.scheme) this.scheme = args.scheme;
  }
}

/**
 * The first auth scheme named by a `WWW-Authenticate` header, or `undefined`.
 *
 * Only the scheme token is read (`Bearer realm="x"` → `"Bearer"`): it is shown
 * to a developer, and the parameters are server-controlled text with no use
 * here.
 */
export function parseWwwAuthenticateScheme(
  header: string | null | undefined,
): string | undefined {
  if (!header) return undefined;
  const scheme = header.trim().split(/[\s,]/, 1)[0] ?? "";
  return isValidHeaderName(scheme) && scheme.length <= 50 ? scheme : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `since010` is false for a manifest that predates spec 0.1.0, where
 * `filterOperators` and `multiSort` are unknown fields and declare nothing.
 * `unlistable` is the first sortable key a sort list cannot carry, if any.
 */
function parseCapabilities(
  value: unknown,
  { since010, unlistable }: { since010: boolean; unlistable?: string },
  warn: (message: string) => void,
): TableCapabilities {
  if (!isRecord(value)) return { ...DEFAULT_CAPABILITIES };
  const filterOperators = since010
    ? parseOperators(value.filterOperators, warn)
    : undefined;
  let multiSort = false;
  if (since010 && value.multiSort !== undefined) {
    if (typeof value.multiSort !== "boolean") {
      warn("Ignored capabilities.multiSort: it is not a boolean");
    } else if (value.multiSort && unlistable !== undefined) {
      // The table then sends one sort, which every such key survives, rather
      // than a list that cuts it in two.
      warn(
        `Ignored capabilities.multiSort: sortable column key ${JSON.stringify(unlistable)} contains ${JSON.stringify(ARRAY_DELIMITER)}`,
      );
    } else {
      multiSort = value.multiSort;
    }
  }
  const facetedColumns = Array.isArray(value.facetedColumns)
    ? value.facetedColumns.filter(
        (key): key is string =>
          typeof key === "string" && key.length <= MANIFEST_LIMITS.maxKeyLength,
      )
    : undefined;
  return {
    facets: value.facets === true,
    ...(facetedColumns ? { facetedColumns } : {}),
    totalRowCount: value.totalRowCount === true,
    filterRowCount: value.filterRowCount === true,
    chart: value.chart === true,
    backwardPagination: value.backwardPagination === true,
    actions: value.actions === true,
    ...(filterOperators ? { filterOperators } : {}),
    ...(multiSort ? { multiSort: true } : {}),
  };
}

/**
 * The declared operators this build knows, without repeats. The rest is
 * dropped with a warning and not refused: a newer endpoint may declare an
 * operator this client has no grammar for, and the ones it does know still
 * work.
 */
function parseOperators(
  value: unknown,
  warn: (message: string) => void,
): FilterOperator[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    warn("Ignored capabilities.filterOperators: it is not a list");
    return undefined;
  }
  const known = value.filter(isFilterOperator);
  const unknown = value.filter((name) => !isFilterOperator(name));
  if (unknown.length > 0) {
    warn(
      `Dropped from capabilities.filterOperators, not operators this build knows: ${unknown.map((name) => JSON.stringify(name)).join(", ")}`,
    );
  }
  const operators = [...new Set(known)];
  if (operators.length < known.length) {
    warn("Dropped repeated names from capabilities.filterOperators");
  }
  return operators;
}

function parseDefaults(
  value: unknown,
  keys: ReadonlySet<string>,
): TableManifestDefaults | undefined {
  if (!isRecord(value)) return undefined;
  const defaults: TableManifestDefaults = {};

  if (isRecord(value.sort) && typeof value.sort.id === "string") {
    // A default sort on a column that does not exist would be written straight
    // into the URL and then fail to resolve against the table.
    if (keys.has(value.sort.id)) {
      defaults.sort = { id: value.sort.id, desc: value.sort.desc === true };
    }
  }

  if (
    typeof value.size === "number" &&
    Number.isInteger(value.size) &&
    value.size > 0
  ) {
    defaults.size = value.size;
  }

  if (isRecord(value.columnVisibility)) {
    const visibility: Record<string, boolean> = {};
    for (const [key, visible] of Object.entries(value.columnVisibility)) {
      if (keys.has(key) && typeof visible === "boolean") {
        visibility[key] = visible;
      }
    }
    if (Object.keys(visibility).length > 0) {
      defaults.columnVisibility = visibility;
    }
  }

  return Object.keys(defaults).length > 0 ? defaults : undefined;
}

function parseAuth(
  value: unknown,
  warn: (message: string) => void,
): TableManifestAuth | undefined {
  if (value === undefined) return undefined;
  if (isRecord(value)) {
    if (value.type === "none" || value.type === "bearer") {
      return { type: value.type };
    }
    if (value.type === "apiKey") {
      if (isValidHeaderName(value.header)) {
        return { type: "apiKey", header: value.header };
      }
      warn("Dropped the auth config: `header` is not a valid HTTP header name");
      return undefined;
    }
  }
  // An unknown scheme may be one a newer spec added. It only changes what an
  // auth failure says, so dropping it is safe.
  warn("Dropped the auth config: unknown or malformed `type`");
  return undefined;
}

function parseChart(
  value: unknown,
  keys: ReadonlySet<string>,
  warn: (message: string) => void,
): TableChartConfig | undefined {
  if (!isRecord(value)) return undefined;

  if (typeof value.columnKey !== "string" || !keys.has(value.columnKey)) {
    // Without a column to bucket over there is nothing to draw, and a chart
    // pinned to a column that no longer exists is worse than no chart.
    warn("Dropped the chart config: `columnKey` names no column in the schema");
    return undefined;
  }

  const series = (Array.isArray(value.series) ? value.series : [])
    .filter(
      (item): item is Record<string, unknown> =>
        isRecord(item) &&
        typeof item.key === "string" &&
        item.key.length > 0 &&
        item.key.length <= MANIFEST_LIMITS.maxKeyLength,
    )
    .slice(0, MANIFEST_LIMITS.maxColumns)
    .map((item) => ({
      key: item.key as string,
      ...(typeof item.label === "string" ? { label: item.label } : {}),
      ...(typeof item.color === "string" ? { color: item.color } : {}),
    }));

  if (series.length === 0) {
    warn("Dropped the chart config: it declares no series");
    return undefined;
  }

  return {
    columnKey: value.columnKey,
    series,
    ...(typeof value.intervalMs === "number" && value.intervalMs > 0
      ? { intervalMs: value.intervalMs }
      : {}),
  };
}

export type ParseManifestOptions = {
  /** Passed to the action validator — see `sanitizeActionDescriptors`. */
  actionValidation?: ActionValidationOptions;
  /** Called with anything dropped, so a host can log it. */
  onWarning?: (message: string) => void;
};

/**
 * Validate and normalize an untrusted manifest.
 *
 * Throws only for the failures that leave nothing renderable — a missing
 * schema, no columns, no usable primary key. Everything else is repaired or
 * dropped with a warning, because one bad column should not blank the table.
 */
export function parseTableManifest(
  value: unknown,
  options?: ParseManifestOptions,
): TableManifest {
  const warn = options?.onWarning ?? (() => {});

  if (!isRecord(value)) {
    throw new TableManifestError("Manifest is not an object");
  }

  // Absent is accepted: manifests written by hand before the field mattered.
  // So is the number `1`, which endpoints sent before the version became
  // semver. Both are read as 0.0.x manifests (see `since010` below). Otherwise
  // the version must be one this build can read (see `isSupportedManifestVersion`): anything else may be a
  // breaking change, and a guess at it would render the wrong table rather
  // than none.
  if (
    value.version !== undefined &&
    value.version !== LEGACY_TABLE_MANIFEST_VERSION &&
    !isSupportedManifestVersion(value.version)
  ) {
    throw new TableManifestError(
      `Unknown manifest version ${JSON.stringify(value.version)}. This build implements spec ${TABLE_MANIFEST_VERSION} and reads versions ${describeSupportedManifestVersions()}, the legacy number ${LEGACY_TABLE_MANIFEST_VERSION}, or no version.`,
    );
  }

  // `migrateSchemaJSON` already normalizes every descriptor field and brings
  // older versions forward, so this only has to add the bounds it does not. Its
  // own rejection is re-thrown as a `TableManifestError` so that a caller has
  // one error type to catch for "this endpoint did not answer with a manifest".
  let schema: SchemaJSON;
  try {
    schema = migrateSchemaJSON(value.schema);
  } catch (cause) {
    throw new TableManifestError(
      `Manifest schema is not usable: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
  }

  if (schema.columns.length === 0) {
    throw new TableManifestError("Manifest schema has no columns");
  }
  if (schema.columns.length > MANIFEST_LIMITS.maxColumns) {
    throw new TableManifestError(
      `Manifest schema has ${schema.columns.length} columns, over the limit of ${MANIFEST_LIMITS.maxColumns}`,
    );
  }

  const seenKeys = new Set<string>();
  const columns = schema.columns.filter((column) => {
    if (column.key.length === 0) {
      warn("Dropped a column with an empty key");
      return false;
    }
    if (column.key.length > MANIFEST_LIMITS.maxKeyLength) {
      warn(`Dropped column ${JSON.stringify(column.key)}: key too long`);
      return false;
    }
    if (!isSafeColumnKey(column.key)) {
      warn(`Dropped column ${JSON.stringify(column.key)}: reserved key`);
      return false;
    }
    // An empty label is not merely ugly: `createTableSchema.fromJSON` rejects
    // it, which throws inside the component and blanks the whole table.
    if (column.label.length === 0) {
      warn(`Dropped column ${JSON.stringify(column.key)}: empty label`);
      return false;
    }
    if (column.label.length > MANIFEST_LIMITS.maxLabelLength) {
      warn(`Dropped column ${JSON.stringify(column.key)}: label too long`);
      return false;
    }
    // The definition is keyed by column key, so a duplicate would silently
    // overwrite the first with no diagnostic.
    if (seenKeys.has(column.key)) {
      warn(`Dropped column ${JSON.stringify(column.key)}: duplicate key`);
      return false;
    }
    seenKeys.add(column.key);
    return true;
  });

  if (columns.length === 0) {
    throw new TableManifestError("Manifest schema has no usable columns");
  }

  const keys = new Set(columns.map((column) => column.key));

  const primaryKey =
    typeof value.primaryKey === "string" && keys.has(value.primaryKey)
      ? value.primaryKey
      : null;
  if (!primaryKey) {
    throw new TableManifestError(
      "Manifest primaryKey is missing or names a column that does not exist",
    );
  }

  // Migration from 0.0.x: `filterOperators` and `multiSort` did not exist
  // there, and unknown fields are ignored, so on such a manifest they declare
  // nothing. Reading them would send `?level=!error` or a sort list to an
  // endpoint that takes either for a plain value. A manifest with no version
  // or the legacy `1` predates 0.1.0 as well.
  const theirs = parseSemver(value.version);
  const since010 = theirs !== null && (theirs.major > 0 || theirs.minor > 0);
  const capabilities = parseCapabilities(
    value.capabilities,
    { since010, unlistable: unlistableSortKeys(columns)[0] },
    warn,
  );

  const { actions, rejected } = sanitizeActionDescriptors(
    Array.isArray(value.actions)
      ? value.actions.slice(0, MANIFEST_LIMITS.maxActions)
      : undefined,
    options?.actionValidation,
  );
  for (const rejection of rejected) {
    warn(`Dropped action ${rejection.id}: ${rejection.reason}`);
  }

  return {
    version: TABLE_MANIFEST_VERSION,
    schema: { version: schema.version, columns },
    primaryKey,
    ...(typeof value.rowLabel === "string" &&
    value.rowLabel.length <= MANIFEST_LIMITS.maxLabelLength
      ? { rowLabel: value.rowLabel }
      : {}),
    capabilities,
    ...(() => {
      const chart = parseChart(value.chart, keys, warn);
      return chart ? { chart } : {};
    })(),
    ...(actions.length > 0 ? { actions } : {}),
    ...(() => {
      const defaults = parseDefaults(value.defaults, keys);
      return defaults ? { defaults } : {};
    })(),
    ...(() => {
      const auth = parseAuth(value.auth, warn);
      return auth ? { auth } : {};
    })(),
  };
}

// ── ETag ────────────────────────────────────────────────────────────────────

/**
 * FNV-1a over the serialized manifest.
 *
 * A schema changes on deploy, not per request, so the point of the ETag is to
 * turn the client's revalidation into a 304 rather than a re-download. A
 * non-cryptographic hash is the right tool: this guards cache freshness, not
 * integrity.
 */
export function manifestETag(manifest: TableManifest): string {
  const json = JSON.stringify(manifest);
  let hash = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) {
    hash ^= json.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return `"${hash.toString(16)}-${json.length.toString(16)}"`;
}

// ── Server ──────────────────────────────────────────────────────────────────

export type ManifestHandlerOptions = {
  /**
   * `Cache-Control` for the response. The default revalidates every time and
   * relies on the ETag for the cheap path, which is the safe default for
   * something that changes on deploy without a version in its URL.
   */
  cacheControl?: string;
  /** Extra response headers — CORS, most likely. */
  headers?: Record<string, string>;
};

/**
 * A `Request → Response` handler serving the manifest, with ETag revalidation.
 *
 * Pass a function rather than a value when the manifest depends on the request
 * — per-tenant columns, or actions that depend on the caller's permissions.
 */
export function createTableManifestHandler(
  manifest: TableManifest | ((request: Request) => TableManifest),
  options?: ManifestHandlerOptions,
) {
  return async function handler(request: Request): Promise<Response> {
    const resolved =
      typeof manifest === "function" ? manifest(request) : manifest;
    const etag = manifestETag(resolved);

    const headers: Record<string, string> = {
      "content-type": "application/json",
      etag,
      "cache-control": options?.cacheControl ?? "no-cache",
      ...options?.headers,
    };

    // `If-None-Match` may carry a list, and a proxy may have weakened the tag.
    const ifNoneMatch = request.headers.get("if-none-match");
    if (ifNoneMatch) {
      const candidates = ifNoneMatch
        .split(",")
        .map((value) => value.trim().replace(/^W\//, ""));
      if (candidates.includes(etag) || candidates.includes("*")) {
        return new Response(null, { status: 304, headers });
      }
    }

    return new Response(JSON.stringify(resolved), { status: 200, headers });
  };
}

// ── Client ──────────────────────────────────────────────────────────────────

export type FetchManifestOptions = ParseManifestOptions & {
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  credentials?: RequestCredentials;
  fetch?: typeof fetch;
  signal?: AbortSignal;
};

/**
 * Fetch and validate a manifest.
 *
 * Deliberately not wired to React Query here — the manifest is needed *before*
 * the query layer exists, because the URL-state adapter is built from it.
 */
export async function fetchTableManifest(
  url: string,
  options?: FetchManifestOptions,
): Promise<TableManifest> {
  const doFetch = options?.fetch ?? fetch;
  const headers =
    typeof options?.headers === "function"
      ? await options.headers()
      : options?.headers;

  const response = await doFetch(url, {
    headers,
    credentials: options?.credentials,
    signal: options?.signal,
  });

  if (response.status === 401 || response.status === 403) {
    throw new TableManifestAuthError({
      status: response.status,
      url,
      scheme: parseWwwAuthenticateScheme(
        response.headers.get("www-authenticate"),
      ),
    });
  }

  if (!response.ok) {
    throw new TableManifestError(
      `Could not load the table manifest from ${url}: ${response.status} ${response.statusText}`.trim(),
    );
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (cause) {
    throw new TableManifestError(
      `The table manifest at ${url} is not valid JSON`,
      { cause },
    );
  }

  return parseTableManifest(payload, options);
}

// ── Row accessors ───────────────────────────────────────────────────────────

/** Reads a possibly-dotted key path off a row. */
function readPath(row: unknown, path: string): unknown {
  if (row === null || typeof row !== "object") return undefined;
  if (!isSafeColumnKey(path)) return undefined;
  const record = row as Record<string, unknown>;
  // Rows may carry the dotted key literally — `createDrizzleHandler` projects
  // `"timing.dns"` as a flat property — so the exact key wins before walking.
  if (Object.hasOwn(record, path)) return record[path];
  if (!path.includes(".")) return undefined;
  let current: unknown = row;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    // Own data only. `isSafeColumnKey` is a name list and cannot catch
    // `"meta.toString"`, which otherwise resolves an inherited method — the
    // same value on every row, collapsing every row id onto one.
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

export type RowAccessors<TRow> = {
  /** The row's wire identity, from `manifest.primaryKey`. */
  getRowId: (row: TRow) => string;
  /**
   * A human name for the row, from `manifest.rowLabel`. `undefined` when the
   * manifest declared none — callers then fall back to static copy rather than
   * reading an internal id out loud.
   */
  getRowLabel?: (row: TRow) => string;
};

/**
 * Derive `getRowId` / `getRowLabel` from a manifest.
 *
 * These were hand-written closures at every call site
 * (`getRowId={(row) => row.uuid}`), which a table pointed at an endpoint cannot
 * supply. `rowLabel` is a template over column keys — `"{method} {pathname}"` —
 * with unknown keys left as written, so a typo is visible rather than silent.
 */
export function createRowAccessors<TRow = unknown>(
  manifest: Pick<TableManifest, "primaryKey" | "rowLabel">,
): RowAccessors<TRow> {
  const getRowId = (row: TRow): string => {
    const value = readPath(row, manifest.primaryKey);
    // Coerced rather than asserted: the id addresses a row in the DOM and on
    // the wire, and a numeric primary key is perfectly ordinary.
    return value === null || value === undefined ? "" : String(value);
  };

  const template = manifest.rowLabel;
  if (!template) return { getRowId };

  return {
    getRowId,
    getRowLabel: (row: TRow): string =>
      template.replace(/\{([^{}]+)\}/g, (match, key: string) => {
        const value = readPath(row, key.trim());
        return value === null || value === undefined ? match : String(value);
      }),
  };
}
