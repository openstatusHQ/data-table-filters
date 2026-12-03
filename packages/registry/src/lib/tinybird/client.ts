import type { Sql } from "./sql";

/**
 * Runs one query and returns its rows. The handler only ever calls this, so
 * any ClickHouse-compatible service can stand in for Tinybird by passing its
 * own.
 */
export type TinybirdQuery = (sql: Sql) => Promise<Record<string, unknown>[]>;

/** A failure whose message is safe to show: it never carries the SQL. */
export class TinybirdError extends Error {
  readonly status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.name = "TinybirdError";
    if (status !== undefined) this.status = status;
  }
}

type JsonResult = {
  meta?: { name: string; type: string }[];
  data?: Record<string, unknown>[];
  error?: string;
};

/** `Nullable(…)` and `LowCardinality(…)` wrappers, in either order. */
const WRAPPERS = "(?:(?:Nullable|LowCardinality)\\()*";

/** `DateTime`, `DateTime64(3)`, `LowCardinality(Nullable(DateTime))`, … */
function isDateType(type: string): boolean {
  return new RegExp(`^${WRAPPERS}DateTime`).test(type);
}

/** Integer and decimal types a client may receive as strings. */
function isNumericType(type: string): boolean {
  return new RegExp(`^${WRAPPERS}(U?Int|Float|Decimal)`).test(type);
}

/**
 * Whether a quoted number survives as a JavaScript number: finite, and for
 * an integer, no larger than 2^53 (a `UInt64` id may not be).
 */
function isExactNumber(value: string): boolean {
  const n = Number(value);
  if (!Number.isFinite(n)) return false;
  return !/^-?\d+$/.test(value) || Number.isSafeInteger(n);
}

/**
 * Turn a `FORMAT JSON` result into rows: timestamps (sent as ISO strings in
 * UTC, see `date_time_output_format`) become `Date`s, and numbers a server
 * quoted become numbers again. A column with any value that would not
 * survive that (an integer beyond 2^53) stays strings in every row, so one
 * column never mixes the two types.
 */
export function decodeJsonResult(
  result: JsonResult,
): Record<string, unknown>[] {
  const rows = result.data ?? [];
  const dates = new Set<string>();
  const numbers = new Set<string>();
  for (const { name, type } of result.meta ?? []) {
    if (isDateType(type)) dates.add(name);
    else if (isNumericType(type)) numbers.add(name);
  }
  if (dates.size === 0 && numbers.size === 0) return rows;
  for (const key of numbers) {
    const lossy = rows.some((row) => {
      const value = row[key];
      return typeof value === "string" && value !== "" && !isExactNumber(value);
    });
    if (lossy) numbers.delete(key);
  }
  return rows.map((row) => {
    const out = { ...row };
    for (const key of dates) {
      const value = out[key];
      if (typeof value === "string") out[key] = new Date(value);
    }
    for (const key of numbers) {
      const value = out[key];
      if (typeof value === "string" && value !== "") {
        out[key] = Number(value);
      }
    }
    return out;
  });
}

/** Appended to every query: JSON out, timestamps as UTC ISO strings. */
const SUFFIX = " SETTINGS date_time_output_format='iso' FORMAT JSON";

export type TinybirdClientConfig = {
  /** `https://api.tinybird.co`, a region host, or `http://localhost:7181`. */
  baseUrl: string;
  /** A token that can read the datasource. Only ever sent to `baseUrl`. */
  token: string;
  /** Defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /**
   * Called with Tinybird's own error text when a query fails, for your
   * server logs. It can quote the query, so it is never put in the thrown
   * error.
   */
  onError?: (detail: { status: number; message: string }) => void;
  /** Give up on a query after this long. Defaults to 30 seconds. */
  timeoutMs?: number;
};

/**
 * Queries through Tinybird's Query API (`POST /v0/sql`).
 *
 * The SQL comes from the handler, so it never starts with `%` and Tinybird's
 * templating stays off. Errors are rebuilt rather than passed on: Tinybird's
 * message can quote the query.
 */
export function tinybirdQuery(config: TinybirdClientConfig): TinybirdQuery {
  const doFetch = config.fetch ?? fetch;
  const url = `${config.baseUrl.replace(/\/+$/, "")}/v0/sql`;
  const timeoutMs = config.timeoutMs ?? 30_000;
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError(
      "tinybirdQuery: `timeoutMs` must be a positive number of milliseconds",
    );
  }

  async function reportError(response: Response): Promise<void> {
    if (!config.onError) return;
    const text = await response.text().catch(() => "");
    let message = text;
    try {
      message = (JSON.parse(text) as JsonResult).error ?? text;
    } catch {
      // Not JSON; pass the text on.
    }
    config.onError({ status: response.status, message });
  }

  return async (sql) => {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${config.token}`,
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ q: `${sql.sql}${SUFFIX}` }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error instanceof Error && error.name === "TimeoutError") {
        throw new TinybirdError(
          `Tinybird did not answer within ${timeoutMs} ms.`,
        );
      }
      throw new TinybirdError("Could not reach Tinybird.");
    }
    if (response.status === 401 || response.status === 403) {
      await reportError(response);
      throw new TinybirdError(
        `Tinybird rejected the token (HTTP ${response.status}).`,
        response.status,
      );
    }
    if (!response.ok) {
      await reportError(response);
      throw new TinybirdError(
        `Tinybird answered HTTP ${response.status}.`,
        response.status,
      );
    }
    let body: JsonResult;
    try {
      body = (await response.json()) as JsonResult;
    } catch {
      throw new TinybirdError("Tinybird did not answer with JSON.");
    }
    return decodeJsonResult(body);
  };
}
