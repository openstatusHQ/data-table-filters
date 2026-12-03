import {
  TinybirdError,
  tinybirdQuery,
  type TinybirdQuery,
} from "@dtf/registry/lib/tinybird";
import type { ColumnSchema } from "../table-schema";

/**
 * Where the logs live. Defaults to Tinybird Local (`tb local start`), so the
 * example runs with no configuration; set both variables for Tinybird Cloud.
 */
export const TINYBIRD_URL = (
  process.env.TINYBIRD_URL || "http://localhost:7181"
).replace(/\/+$/, "");

/** The datasource `tinybird/datasources/logs.datasource` declares. */
export const DATASOURCE = "logs";

/** Tinybird Local hands out its admin token; anything else needs one set. */
function isLocal(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname === "localhost" || hostname === "127.0.0.1";
}

let token: Promise<string> | undefined;

/**
 * `TINYBIRD_TOKEN`, or — against Tinybird Local only — the local workspace's
 * admin token, read once from its `/tokens` endpoint.
 */
export function tinybirdToken(): Promise<string> {
  if (process.env.TINYBIRD_TOKEN) {
    return Promise.resolve(process.env.TINYBIRD_TOKEN);
  }
  if (!isLocal(TINYBIRD_URL)) {
    return Promise.reject(
      new TinybirdError(
        "Set TINYBIRD_TOKEN to a token that can read the logs.",
      ),
    );
  }
  token ??= fetch(`${TINYBIRD_URL}/tokens`)
    .then(async (response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const body = (await response.json()) as {
        workspace_admin_token?: string;
      };
      if (!body.workspace_admin_token) throw new Error("no admin token");
      return body.workspace_admin_token;
    })
    .catch((error: unknown) => {
      token = undefined;
      throw new TinybirdError(
        `Could not read a token from Tinybird Local at ${TINYBIRD_URL} (${String(error instanceof Error ? error.message : error)}). Is it running? Start it with: tb local start`,
      );
    });
  return token;
}

/** Queries Tinybird, resolving the token on first use. */
export const query: TinybirdQuery = async (sql) =>
  tinybirdQuery({
    baseUrl: TINYBIRD_URL,
    token: await tinybirdToken(),
    onError: ({ status, message }) => {
      // Tinybird Local hands out a new admin token when it restarts: forget
      // the cached one so the next request reads it again.
      if (status === 401 || status === 403) token = undefined;
      console.error(`[tinybird] HTTP ${status}: ${message}`);
    },
  })(sql);

/** `2024-03-01 12:00:00.000`: how a `DateTime64(3)` column takes an instant. */
export function clickhouseDateTime(date: Date): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}

/** A table row as the JSON event `logs.datasource` ingests. */
export function toEvent(row: ColumnSchema): Record<string, unknown> {
  return {
    uuid: row.uuid,
    date: clickhouseDateTime(row.date),
    level: row.level,
    status: row.status,
    method: row.method,
    pathname: row.pathname,
    region: row.region,
    latency: row.latency,
    timing_dns: row["timing.dns"],
    timing_connection: row["timing.connection"],
    timing_tls: row["timing.tls"],
    timing_ttfb: row["timing.ttfb"],
    timing_transfer: row["timing.transfer"],
  };
}

/**
 * Append rows through the Events API. `wait=true` returns once they are
 * queryable, and a row the schema refused is reported, not dropped quietly.
 */
export async function appendRows(rows: ColumnSchema[]): Promise<void> {
  const appendToken = await tinybirdToken();
  for (let start = 0; start < rows.length; start += 1000) {
    const batch = rows.slice(start, start + 1000);
    const response = await fetch(
      `${TINYBIRD_URL}/v0/events?name=${DATASOURCE}&wait=true`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${appendToken}` },
        body: batch.map((row) => JSON.stringify(toEvent(row))).join("\n"),
      },
    );
    if (response.status === 401 || response.status === 403) {
      // Tinybird Local hands out a new admin token when it restarts: forget
      // the cached one so `seed --follow` picks the new one up.
      token = undefined;
      throw new TinybirdError(
        `Tinybird rejected the token (HTTP ${response.status}). The token needs append permission on ${DATASOURCE}.`,
        response.status,
      );
    }
    if (!response.ok) {
      throw new Error(
        `Tinybird refused the rows (HTTP ${response.status}): ${await response.text()}. Did you deploy tinybird/datasources/logs.datasource?`,
      );
    }
    const result = (await response.json()) as { quarantined_rows?: number };
    if (result.quarantined_rows) {
      throw new Error(
        `${result.quarantined_rows} rows went to logs_quarantine: the datasource schema does not match toEvent().`,
      );
    }
  }
}
