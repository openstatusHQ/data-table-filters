import {
  escapeOperatorText,
  FILTER_ENCODING,
  FILTER_OPERATOR_ENCODING,
  isContractValid,
  SORT_LIST_ENCODING,
  validateListResponse,
  type ContractIssue,
} from "./contract";

/**
 * A conformance kit for a list endpoint.
 *
 * The filter-semantics corpus in `lib/filters/testing/conformance.ts` answers
 * "does this engine interpret a filter the way the table does". This answers
 * the other half: "does this endpoint speak the HTTP contract" — the parameters
 * it must read, the shape it must return, and whether its manifest tells the
 * truth about itself.
 *
 * It is deliberately a plain async function with no test-framework dependency,
 * so it ships to consumers and can run in their test runner, in CI against a
 * deployed URL, or from a script. That is also why it does not live under
 * `testing/` — the registry does not ship anything from there, and this is a
 * runtime verifier rather than test scaffolding.
 *
 * ## What it cannot check
 *
 * Filter *semantics* — whether `?level=error,warn` returns the right rows —
 * belong to the filter corpus, which needs known data. This kit runs against a
 * live endpoint whose contents it does not know, so it checks structure,
 * self-consistency, and the claims the manifest makes.
 */

/**
 * The part of a `TableManifest` this kit reads.
 *
 * Structural rather than an import of `TableManifest`: the conformance kit
 * ships with the query block, which does not depend on the schema block, and a
 * real manifest satisfies this shape anyway. Keeping it structural is also what
 * lets someone conformance-test an endpoint whose manifest they hand-wrote.
 */
export type ConformanceManifest = {
  primaryKey: string;
  capabilities: {
    facets?: boolean;
    facetedColumns?: readonly string[];
    totalRowCount?: boolean;
    filterRowCount?: boolean;
    chart?: boolean;
    backwardPagination?: boolean;
    /** Spec 0.1.0: the filter operators the endpoint understands. */
    filterOperators?: readonly string[];
    /** Spec 0.1.0: `sort` may be a list of several columns. */
    multiSort?: boolean;
  };
  schema: {
    columns: readonly {
      key: string;
      /** `"timestamp"` marks a column the cursor may run along. */
      kind?: string;
      sortable?: boolean;
      filter?: { type?: string } | null;
    }[];
  };
};

export type ConformanceCheck = {
  id: string;
  description: string;
  status: "pass" | "fail" | "skip";
  /** Why it failed or was skipped, or what a pass let through. */
  detail?: string;
  issues?: ContractIssue[];
};

export type ConformanceReport = {
  checks: ConformanceCheck[];
  passed: number;
  failed: number;
  skipped: number;
  ok: boolean;
};

export type EndpointConformanceOptions = {
  /** The list endpoint, without a query string. */
  url: string;
  /** The manifest this endpoint serves. Its capabilities are what we hold it to. */
  manifest: ConformanceManifest;
  /** Defaults to global `fetch`. Supply one to add auth headers. */
  fetch?: typeof fetch;
  /** Parses a response body. Defaults to `response.json()`. */
  parse?: (response: Response) => Promise<unknown>;
  /** Page size to request. Defaults to 5, to keep the probe cheap. */
  size?: number;
  /**
   * How long one request may take, response body included, before it is
   * recorded as a failure. Defaults to 30 seconds, so an endpoint that never
   * answers cannot hang the run.
   */
  timeoutMs?: number;
};

export const DEFAULT_CONFORMANCE_TIMEOUT_MS = 30_000;

/** The filter operators `runEndpointConformance` sends a request for. */
const PROBED_OPERATORS: readonly string[] = ["not", "gte", "lt"];

function record(
  checks: ConformanceCheck[],
  check: ConformanceCheck,
): ConformanceCheck {
  checks.push(check);
  return check;
}

function pass(id: string, description: string): ConformanceCheck {
  return { id, description, status: "pass" };
}

function fail(
  id: string,
  description: string,
  detail: string,
  issues?: ContractIssue[],
): ConformanceCheck {
  return {
    id,
    description,
    status: "fail",
    detail,
    ...(issues ? { issues } : {}),
  };
}

function skip(
  id: string,
  description: string,
  detail: string,
): ConformanceCheck {
  return { id, description, status: "skip", detail };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A thrown request as one line. An `AbortSignal.timeout` rejects with a
 * `TimeoutError` whose message does not say how long it waited.
 */
export function describeRequestError(
  cause: unknown,
  timeoutMs: number,
): string {
  if (cause instanceof Error && cause.name === "TimeoutError") {
    return `no response within ${timeoutMs / 1000}s`;
  }
  return cause instanceof Error ? cause.message : String(cause);
}

function join(url: string, query: string): string {
  if (!query) return url;
  return `${url}${url.includes("?") ? "&" : "?"}${query}`;
}

/**
 * Run every check against a live endpoint.
 *
 * Never throws for a failing endpoint — a thrown request is itself a recorded
 * failure, so one unreachable URL does not hide the other results.
 */
export async function runEndpointConformance(
  options: EndpointConformanceOptions,
): Promise<ConformanceReport> {
  const doFetch = options.fetch ?? fetch;
  const parse = options.parse ?? ((response: Response) => response.json());
  const size = options.size ?? 5;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFORMANCE_TIMEOUT_MS;
  const { manifest, url } = options;
  const checks: ConformanceCheck[] = [];

  const get = async (
    query: string,
  ): Promise<{ payload?: unknown; error?: string }> => {
    // One signal for the request and its body: a server that sends headers
    // and then stalls mid-body would otherwise hang `parse`.
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      // Raced as well as passed: a custom `fetch` may ignore the signal.
      const response = await raceSignal(
        doFetch(join(url, query), { signal }),
        signal,
      );
      if (!response.ok) {
        return { error: `${response.status} ${response.statusText}`.trim() };
      }
      return { payload: await raceSignal(parse(response), signal) };
    } catch (cause) {
      return { error: describeRequestError(cause, timeoutMs) };
    }
  };

  // ── 1. The endpoint answers at all, in the right shape ───────────────────

  const base = await get(`size=${size}`);
  if (base.error || base.payload === undefined) {
    record(
      checks,
      fail(
        "responds",
        "returns a 2xx for an unfiltered request",
        base.error ?? "no body",
      ),
    );
    return summarize(checks);
  }
  record(checks, pass("responds", "returns a 2xx for an unfiltered request"));

  const baseIssues = validateListResponse(base.payload, {
    capabilities: manifest.capabilities,
  });
  record(
    checks,
    isContractValid(baseIssues)
      ? {
          id: "response-shape",
          description: "response matches the list contract",
          status: "pass",
          ...(baseIssues.length > 0 ? { issues: baseIssues } : {}),
        }
      : fail(
          "response-shape",
          "response matches the list contract",
          `${baseIssues.filter((i) => i.severity === "error").length} contract error(s)`,
          baseIssues,
        ),
  );

  // A body that is not an object at all — `null`, a string, an array — has
  // already failed the shape check above, and has nothing further to probe.
  // Reading fields off it would throw, and this function promises not to.
  if (
    typeof base.payload !== "object" ||
    base.payload === null ||
    Array.isArray(base.payload)
  ) {
    return summarize(checks);
  }

  const first = base.payload as {
    data?: unknown[];
    nextCursor?: unknown;
    meta?: Record<string, unknown>;
  };

  // ── 2. `size` is honoured ────────────────────────────────────────────────

  if (Array.isArray(first.data)) {
    const received = `asked for ${size}, received ${first.data.length}`;
    record(
      checks,
      first.data.length <= size
        ? pass("size", "honours the `size` parameter")
        : isTiedGroup(first.data, first.nextCursor, manifest)
          ? {
              ...pass("size", "honours the `size` parameter"),
              detail: `${received}: one group of rows sharing the cursor value, returned whole`,
            }
          : fail("size", "honours the `size` parameter", received),
    );
  }

  // ── 3. Rows carry the primary key ────────────────────────────────────────

  if (Array.isArray(first.data) && first.data.length > 0) {
    const missing = first.data.filter((row) => {
      if (typeof row !== "object" || row === null) return true;
      return readPath(row, manifest.primaryKey) === undefined;
    });
    record(
      checks,
      missing.length === 0
        ? pass("primary-key", "every row carries the manifest's `primaryKey`")
        : fail(
            "primary-key",
            "every row carries the manifest's `primaryKey`",
            `${missing.length} of ${first.data.length} rows have no ${JSON.stringify(manifest.primaryKey)}`,
          ),
    );

    const ids = first.data.map((row) =>
      String(readPath(row as object, manifest.primaryKey)),
    );
    record(
      checks,
      new Set(ids).size === ids.length
        ? pass("primary-key-unique", "primary keys are unique within a page")
        : fail(
            "primary-key-unique",
            "primary keys are unique within a page",
            "the same id appeared twice, so row identity is not stable",
          ),
    );
  } else {
    record(
      checks,
      skip(
        "primary-key",
        "every row carries the manifest's `primaryKey`",
        "the endpoint returned no rows",
      ),
    );
  }

  // ── 4. Declared facets are actually computed ─────────────────────────────

  if (manifest.capabilities.facets) {
    // Defensive: `facets` of `5` has already failed the shape check. Own keys
    // only: `in` would count `constructor` and `toString` as computed.
    const meta = isRecord(first.meta) ? first.meta : {};
    const facets = isRecord(meta.facets) ? meta.facets : {};
    const expected =
      manifest.capabilities.facetedColumns ??
      manifest.schema.columns
        // Only `checkbox` and `slider` need a facet: one wants the set of
        // values, the other wants bounds. An `input` filter is free text and a
        // `timerange` carries its own bounds, so neither has anything to group.
        // "Has a filter descriptor" is the wrong test — a plain `col.string()`
        // gets an `input` filter by default and would be demanded here.
        .filter(
          (column) =>
            column.filter?.type === "checkbox" ||
            column.filter?.type === "slider",
        )
        .map((column) => column.key);
    const absent = expected.filter((key) => !Object.hasOwn(facets, key));
    record(
      checks,
      absent.length === 0
        ? pass("facets", "computes a facet for every column it claims")
        : fail(
            "facets",
            "computes a facet for every column it claims",
            `no facet for: ${absent.join(", ")}`,
          ),
    );
  } else {
    record(
      checks,
      skip(
        "facets",
        "computes a facet for every column it claims",
        "the manifest does not declare `facets`",
      ),
    );
  }

  // ── 5. Declared row counts are actually sent ─────────────────────────────

  const declaredCounts = (["totalRowCount", "filterRowCount"] as const).filter(
    (key) => manifest.capabilities[key],
  );
  if (declaredCounts.length === 0) {
    record(
      checks,
      skip(
        "row-counts",
        "sends every row count it claims",
        "the manifest declares neither `totalRowCount` nor `filterRowCount`",
      ),
    );
  } else {
    const meta = isRecord(first.meta) ? first.meta : {};
    // A non-number is already a contract error in the shape check; this one
    // catches the count that is simply absent, which the contract only warns
    // about because an endpoint may legitimately not count.
    const missing = declaredCounts.filter(
      (key) => typeof meta[key] !== "number",
    );
    record(
      checks,
      missing.length === 0
        ? pass("row-counts", "sends every row count it claims")
        : fail(
            "row-counts",
            "sends every row count it claims",
            `declared but not sent as a number: ${missing.map((key) => `meta.${key}`).join(", ")}`,
          ),
    );
  }

  // ── 6. Paging forwards advances ──────────────────────────────────────────

  if (first.nextCursor === null || first.nextCursor === undefined) {
    record(
      checks,
      skip(
        "paging",
        "a second page returns different rows",
        "the first page was the last page",
      ),
    );
  } else {
    const second = await get(
      `size=${size}&cursor=${encodeURIComponent(String(first.nextCursor))}&direction=next`,
    );
    if (second.error || second.payload === undefined) {
      record(
        checks,
        fail(
          "paging",
          "a second page returns different rows",
          second.error ?? "no body",
        ),
      );
    } else {
      const secondIssues = validateListResponse(second.payload, {
        capabilities: manifest.capabilities,
      });
      // Read nothing off the second page until it is known to be an object
      // with an array of rows: `null` or `{ data: "x" }` would throw here,
      // and has already failed the contract check below.
      const secondData =
        isRecord(second.payload) && Array.isArray(second.payload.data)
          ? (second.payload.data as unknown[])
          : [];
      const firstIds = new Set(
        (Array.isArray(first.data) ? first.data : []).map((row) =>
          String(readPath(row, manifest.primaryKey)),
        ),
      );
      const overlap = secondData.filter((row) =>
        firstIds.has(String(readPath(row, manifest.primaryKey))),
      );

      if (!isContractValid(secondIssues)) {
        record(
          checks,
          fail(
            "paging",
            "a second page returns different rows",
            "the second page does not match the contract",
            secondIssues,
          ),
        );
      } else if (
        secondData.length > 0 &&
        overlap.length === secondData.length
      ) {
        // Every row repeated: the cursor was ignored, which is an infinite
        // scroll that never advances.
        record(
          checks,
          fail(
            "paging",
            "a second page returns different rows",
            "the second page repeated the first page exactly — is `cursor` being read?",
          ),
        );
      } else {
        record(checks, pass("paging", "a second page returns different rows"));
      }
    }
  }

  // ── 7. Backwards paging, when claimed ────────────────────────────────────

  if (!manifest.capabilities.backwardPagination) {
    record(
      checks,
      skip(
        "backward-paging",
        "accepts `direction=prev`",
        "the manifest does not declare `backwardPagination`",
      ),
    );
  } else {
    const prevCursor = (base.payload as { prevCursor?: unknown }).prevCursor;
    if (prevCursor === null || prevCursor === undefined) {
      record(
        checks,
        skip(
          "backward-paging",
          "accepts `direction=prev`",
          "no `prevCursor` to page back from",
        ),
      );
    } else {
      const back = await get(
        `size=${size}&cursor=${encodeURIComponent(String(prevCursor))}&direction=prev`,
      );
      record(
        checks,
        back.error
          ? fail("backward-paging", "accepts `direction=prev`", back.error)
          : isContractValid(
                validateListResponse(back.payload, {
                  capabilities: manifest.capabilities,
                }),
              )
            ? pass("backward-paging", "accepts `direction=prev`")
            : fail(
                "backward-paging",
                "accepts `direction=prev`",
                "the response does not match the contract",
              ),
      );
    }
  }

  // ── 8. Filter operators, when claimed ────────────────────────────────────
  //
  // Nothing is recorded for an endpoint that declares none: it has nothing to
  // hold itself to, and the report of a 0.0.x endpoint stays what it was.

  const operators = manifest.capabilities.filterOperators ?? [];
  const sample = Array.isArray(first.data) ? first.data[0] : undefined;
  const baseCount = first.meta?.filterRowCount;
  const countOf = (payload: unknown): unknown =>
    isRecord(payload) && isRecord(payload.meta)
      ? payload.meta.filterRowCount
      : undefined;
  const rowsOf = (payload: unknown): unknown[] =>
    isRecord(payload) && Array.isArray(payload.data) ? payload.data : [];
  const { prefixes } = FILTER_OPERATOR_ENCODING;
  const encode = (key: string, prefix: string, value: string) =>
    `size=${size}&${encodeURIComponent(key)}=${encodeURIComponent(
      `${prefix}${escapeOperatorText(value)}`,
    )}`;

  if (operators.includes("not")) {
    const description = "`!` returns the rows the plain filter does not";
    // A checkbox column whose cell in the first row is one plain value.
    const probe = manifest.schema.columns
      .filter((column) => column.filter?.type === "checkbox")
      .map((column) => ({
        key: column.key,
        cell: sample === undefined ? undefined : readPath(sample, column.key),
      }))
      .find(
        ({ cell }) =>
          (typeof cell === "string" ||
            typeof cell === "number" ||
            typeof cell === "boolean") &&
          String(cell) !== "" &&
          !String(cell).includes(FILTER_ENCODING.array),
      );
    if (!probe) {
      record(
        checks,
        skip(
          "operator-not",
          description,
          "no row with a single value in a checkbox column to negate",
        ),
      );
    } else {
      const value = String(probe.cell);
      const plain = await get(encode(probe.key, "", value));
      const negated = await get(encode(probe.key, prefixes.not, value));
      const kept = rowsOf(negated.payload).filter(
        (row) => String(readPath(row, probe.key)) === value,
      );
      const [all, matching, rest] = [
        baseCount,
        countOf(plain.payload),
        countOf(negated.payload),
      ];
      const error = plain.error ?? negated.error;
      const miscounted =
        manifest.capabilities.filterRowCount === true &&
        typeof all === "number" &&
        typeof matching === "number" &&
        typeof rest === "number" &&
        matching + rest !== all;
      // The three counts come from three requests, so on a table that is
      // taking rows they need not add up. Asked again only when they do not:
      // a total that moved since the first request says nothing either way.
      const allNow =
        miscounted && !error
          ? countOf((await get(`size=${size}`)).payload)
          : all;
      record(
        checks,
        error
          ? fail("operator-not", description, error)
          : kept.length > 0
            ? fail(
                "operator-not",
                description,
                `?${probe.key}=${prefixes.not}${value} returned ${kept.length} row(s) whose ${probe.key} is ${JSON.stringify(value)}`,
              )
            : !miscounted
              ? pass("operator-not", description)
              : typeof allNow === "number" && allNow !== all
                ? {
                    ...pass("operator-not", description),
                    detail: `the row count moved from ${String(all)} to ${String(allNow)} during the probe, so the counts were not compared`,
                  }
                : fail(
                    "operator-not",
                    description,
                    `${String(matching)} row(s) match ${probe.key}=${value} and ${String(rest)} match its negation, but there are ${String(all)} in total: a negation is the exact complement, rows with no value included`,
                  ),
      );
    }
  }

  if (operators.includes("gte") || operators.includes("lt")) {
    const description = "`>=` and `<` compare against one number";
    const probe = manifest.schema.columns
      .filter(
        (column) =>
          column.filter?.type === "slider" ||
          (column.filter?.type === "input" && column.kind === "number"),
      )
      .flatMap((column) => {
        const cell =
          sample === undefined ? undefined : readPath(sample, column.key);
        return typeof cell === "number" && cell >= 0
          ? [{ key: column.key, bound: cell }]
          : [];
      })[0];
    if (!probe) {
      record(
        checks,
        skip(
          "operator-compare",
          description,
          "no row with a number in a slider or number input column to compare",
        ),
      );
    } else {
      const { bound } = probe;
      const wrong: string[] = [];
      let error: string | undefined;
      for (const [name, holds] of [
        ["gte", (cell: number) => cell >= bound],
        ["lt", (cell: number) => cell < bound],
      ] as const) {
        if (!operators.includes(name)) continue;
        const response = await get(
          encode(probe.key, prefixes[name], String(bound)),
        );
        error ??= response.error;
        const broken = rowsOf(response.payload).filter((row) => {
          const cell = readPath(row, probe.key);
          return typeof cell !== "number" || !holds(cell);
        });
        if (broken.length > 0) {
          wrong.push(
            `?${probe.key}=${prefixes[name]}${bound} returned ${broken.length} row(s) that do not satisfy it`,
          );
        }
      }
      record(
        checks,
        error
          ? fail("operator-compare", description, error)
          : wrong.length > 0
            ? fail("operator-compare", description, wrong.join("; "))
            : pass("operator-compare", description),
      );
    }
  }

  // Only `not` on a checkbox column, `>=` and `<` are probed above. Said in
  // the report, so that a pass is not read as covering every declared name.
  const unprobed = operators.filter((name) => !PROBED_OPERATORS.includes(name));
  if (unprobed.length > 0) {
    record(
      checks,
      skip(
        "operators-unprobed",
        "probes every declared filter operator",
        `not probed: ${unprobed.join(", ")}. This kit checks \`not\` on a checkbox column, \`gte\` and \`lt\`; the filter corpus (lib/filters/testing/conformance.ts) covers the rest`,
      ),
    );
  }

  // ── 9. A sort on several columns, when claimed ───────────────────────────
  //
  // Like the operators, nothing is recorded for an endpoint that does not
  // declare it. What a list must do cannot be read off the rows alone: an
  // endpoint that pages by a timestamp cursor orders by the cursor first, so
  // the page is not globally ordered by the list. What can be held is that the
  // list is split at all. An endpoint that does not split it takes
  // `a.asc,b.desc` for one unknown column and stops sorting, so the first
  // entry must order the page exactly as the same sort sent alone does: the
  // second entry only moves rows the first one left tied.
  //
  // That is all this proves. An endpoint that splits the list and then orders
  // by its first entry alone passes too. Holding the second entry to the rows
  // the first left tied would fail a conforming endpoint: one that orders by
  // its cursor first decides those ties by the cursor, and which column that
  // is cannot be told from outside.

  if (manifest.capabilities.multiSort) {
    const description = "splits a `sort` list into its entries";
    // A timestamp column is likely the cursor, which leads the order anyway:
    // it makes the weaker first entry.
    const sortable = manifest.schema.columns
      .filter((column) => column.sortable)
      .sort(
        (a, b) =>
          Number(a.kind === "timestamp") - Number(b.kind === "timestamp"),
      );
    const [primary, secondary] = sortable;
    if (!primary || !secondary) {
      record(
        checks,
        skip("multi-sort", description, "fewer than two sortable columns"),
      );
    } else {
      const single = `${primary.key}${FILTER_ENCODING.sort}asc`;
      const list = `${single}${SORT_LIST_ENCODING.delimiter}${secondary.key}${FILTER_ENCODING.sort}desc`;
      const cells = (payload: unknown) =>
        JSON.stringify(
          rowsOf(payload).map((row) => readPath(row, primary.key)),
        );
      const alone = await get(
        `size=${size}&sort=${encodeURIComponent(single)}`,
      );
      const listed = await get(`size=${size}&sort=${encodeURIComponent(list)}`);
      const error = alone.error ?? listed.error;
      record(
        checks,
        error
          ? fail("multi-sort", description, error)
          : !isContractValid(validateListResponse(listed.payload))
            ? fail(
                "multi-sort",
                description,
                `the response to ?sort=${list} does not match the contract`,
              )
            : cells(alone.payload) !== cells(listed.payload)
              ? fail(
                  "multi-sort",
                  description,
                  `?sort=${list} does not order ${JSON.stringify(primary.key)} as ?sort=${single} does: the list is not read entry by entry`,
                )
              : {
                  ...pass("multi-sort", description),
                  detail: `?sort=${list} orders ${JSON.stringify(primary.key)} as ?sort=${single} does; the order ${JSON.stringify(secondary.key)} gives the rows it left tied is not checked`,
                },
      );
    }
  }

  // ── 10. An unknown parameter does not break the endpoint ─────────────────

  const noisy = await get(`size=${size}&__dtf_unknown_param=1`);
  record(
    checks,
    noisy.error
      ? fail(
          "unknown-param",
          "ignores an unrecognised query parameter",
          `an unknown parameter produced ${noisy.error} — the table adds view-state params that never narrow results`,
        )
      : pass("unknown-param", "ignores an unrecognised query parameter"),
  );

  return summarize(checks);
}

/**
 * `promise`, or a rejection once `signal` aborts — for a custom `fetch` or
 * `parse` that does not honour the signal itself.
 */
function raceSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

/** A cursor or a cell as epoch milliseconds, however the endpoint wrote it. */
function toTime(value: unknown): number | null {
  if (value instanceof Date) {
    const time = value.getTime();
    return Number.isNaN(time) ? null : time;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value !== "") {
    // A cursor that crossed the wire as text: `Date.parse("1700000000000")` is
    // NaN, and `Date.parse("50")` is the year 1950.
    if (/^-?\d+$/.test(value)) return Number(value);
    const time = Date.parse(value);
    return Number.isNaN(time) ? null : time;
  }
  return null;
}

/**
 * Whether a page that came back larger than `size` is one group of rows that
 * all sit on the cursor value.
 *
 * `size` exists so the table can ask for a page rather than the whole list, and
 * the check exists to catch an endpoint that ignores it. A tied group is a
 * different thing. With a cursor over a timestamp the next page is read with a
 * strict `<`, so rows sharing the boundary value cannot be split across two
 * pages — whichever half did not fit would never be returned by any page. An
 * endpoint that keeps the group whole is choosing a page that is too long over
 * rows that silently go missing, which is the right choice and the one
 * `createDrizzleHandler` makes.
 *
 * The test is that every row carries the page's `nextCursor` in one timestamp
 * column. An endpoint ignoring `size` returns rows spread along the cursor, so
 * it cannot pass this by accident.
 *
 * Only columns the manifest calls `timestamp` are considered, and a manifest
 * that names none gets no exemption. Guessing from the rows would let an offset
 * cursor of 50 over rows that all carry `quantity: 50` pass as a tie, and a
 * verifier that errs should err towards failing.
 */
function isTiedGroup(
  rows: unknown[],
  nextCursor: unknown,
  manifest: ConformanceManifest,
): boolean {
  const cursor = toTime(nextCursor);
  if (cursor === null || rows.length === 0) return false;

  const timestampKeys = manifest.schema.columns
    .filter((column) => column.kind === "timestamp")
    .map((column) => column.key);

  return timestampKeys.some((key) =>
    rows.every((row) => toTime(readPath(row, key)) === cursor),
  );
}

/** Reads a possibly-dotted key path off a row. */
function readPath(row: unknown, path: string): unknown {
  if (row === null || typeof row !== "object") return undefined;
  // A row may carry the dotted key literally — `createDrizzleHandler` projects
  // `"timing.dns"` as a flat property — so the exact key wins before walking.
  if (Object.hasOwn(row, path)) return (row as Record<string, unknown>)[path];
  if (!path.includes(".")) return undefined;
  let current: unknown = row;
  for (const segment of path.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    // Own data only. `row.toString` and `row.constructor` exist on every
    // object, so reading them made a missing primary key look present — and
    // identical on every row.
    if (!Object.hasOwn(current, segment)) return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

function summarize(checks: ConformanceCheck[]): ConformanceReport {
  const passed = checks.filter((check) => check.status === "pass").length;
  const failed = checks.filter((check) => check.status === "fail").length;
  const skipped = checks.filter((check) => check.status === "skip").length;
  return { checks, passed, failed, skipped, ok: failed === 0 };
}

/** A one-line-per-check summary, for a CI log. */
export function formatConformanceReport(report: ConformanceReport): string {
  const symbol = { pass: "PASS", fail: "FAIL", skip: "SKIP" } as const;
  const lines = report.checks.map((check) => {
    const head = `${symbol[check.status]}  ${check.id}: ${check.description}`;
    return check.detail ? `${head}\n      ${check.detail}` : head;
  });
  lines.push(
    `\n${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped`,
  );
  return lines.join("\n");
}
