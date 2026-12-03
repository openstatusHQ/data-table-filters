import SuperJSON from "superjson";
import {
  DEFAULT_CONFORMANCE_TIMEOUT_MS,
  describeRequestError,
  runEndpointConformance,
  type ConformanceCheck,
  type ConformanceReport,
} from "../src/lib/data-table/conformance";
import {
  parseTableManifest,
  type TableManifest,
} from "../src/lib/table-schema/manifest";

/**
 * The logic behind `pnpm --filter @dtf/registry conformance`.
 *
 * Kept apart from the entry file so every piece — argument parsing, header
 * handling, the run itself and the report — is testable without a process.
 * The checks themselves are `runEndpointConformance`; this only fetches and
 * validates the manifest first, adds headers, and prints the result.
 */

export const EXIT = { ok: 0, failed: 1, usage: 2 } as const;
export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

export const USAGE = `Usage: conformance <manifest-url> [options]

Checks a data-table endpoint against the list contract, holding it to the
capabilities its manifest declares.

Options:
  --data-url <url>         The list endpoint. Defaults to the manifest URL
                           with a trailing /schema removed. May be relative
                           to the manifest URL.
  --header "Name: value"   Sent on every request. Repeat for several.
                           Values are never printed.
  --json                   Print a machine-readable report.
  -h, --help               Show this help.

Exit codes: 0 every check passed, 1 a check failed, 2 usage error.`;

export type Header = { name: string; value: string };

export type CliOptions = {
  manifestUrl: string;
  dataUrl?: string;
  headers: Header[];
  json: boolean;
  /**
   * Per-request timeout, manifest included. Not a flag: the default is
   * generous, and tests shorten it.
   */
  timeoutMs?: number;
};

export type ParsedArgs =
  | { kind: "run"; options: CliOptions }
  | { kind: "help" }
  | { kind: "error"; message: string };

/** An RFC 9110 field name: one `token`. */
const HEADER_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Parse `"Name: value"`. The error message names the header at most, never its
 * value — the value is usually a secret.
 */
export function parseHeader(raw: string): Header | { error: string } {
  const colon = raw.indexOf(":");
  if (colon === -1) {
    return { error: 'a --header must look like "Name: value"' };
  }
  const name = raw.slice(0, colon).trim();
  const value = raw.slice(colon + 1).trim();
  if (!HEADER_NAME.test(name)) {
    return {
      error: 'a --header must start with a valid name, as in "Name: value"',
    };
  }
  if (value === "") {
    return { error: `--header ${name} has an empty value` };
  }
  return { name, value };
}

/** `new URL(value, base).href`, or `""` when `value` is not a URL at all. */
function resolveOrEmpty(value: string, base: string): string {
  try {
    return new URL(value, base).href;
  } catch {
    return "";
  }
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const headers: Header[] = [];
  let dataUrl: string | undefined;
  let json = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    // `pnpm run x -- args` forwards the separator on some pnpm versions.
    if (arg === "--") continue;
    if (arg === "-h" || arg === "--help") return { kind: "help" };
    if (arg === "--json") {
      json = true;
      continue;
    }

    const flag = /^(--data-url|--header)(?:=([^]*))?$/.exec(arg);
    if (flag) {
      const name = flag[1]!;
      let value = flag[2];
      if (value === undefined) {
        value = argv[i + 1];
        if (value === undefined) {
          return { kind: "error", message: `${name} needs a value` };
        }
        i++;
      }
      if (name === "--data-url") {
        dataUrl = value;
      } else {
        const header = parseHeader(value);
        if ("error" in header) return { kind: "error", message: header.error };
        headers.push(header);
      }
      continue;
    }

    if (arg.startsWith("-")) {
      // The flag name only: a mistyped `--headers=Authorization: Bearer …`
      // must not print the token to stderr and into CI logs.
      return { kind: "error", message: `unknown option ${arg.split("=")[0]}` };
    }
    positionals.push(arg);
  }

  if (positionals.length === 0) {
    return { kind: "error", message: "missing <manifest-url>" };
  }
  if (positionals.length > 1) {
    return {
      kind: "error",
      message: `expected one <manifest-url>, got ${positionals.length}`,
    };
  }
  const manifestUrl = positionals[0]!;
  if (!isHttpUrl(manifestUrl)) {
    return {
      kind: "error",
      message: `<manifest-url> must be an absolute http(s) URL`,
    };
  }
  if (
    dataUrl !== undefined &&
    !isHttpUrl(resolveOrEmpty(dataUrl, manifestUrl))
  ) {
    return { kind: "error", message: "--data-url must be an http(s) URL" };
  }

  return {
    kind: "run",
    options: {
      manifestUrl,
      ...(dataUrl !== undefined ? { dataUrl } : {}),
      headers,
      json,
    },
  };
}

/**
 * Where the rows live. Mirrors `defaultDataEndpoint` in `data-table-remote`
 * (`/api/logs/schema` → `/api/logs`), applied to the path only so a query
 * string on the manifest URL survives.
 */
export function resolveDataUrl(manifestUrl: string, dataUrl?: string): string {
  if (dataUrl !== undefined) return new URL(dataUrl, manifestUrl).href;
  const url = new URL(manifestUrl);
  url.pathname = url.pathname.replace(/\/schema\/?$/, "") || "/";
  return url.href;
}

/** A `fetch` that sends `headers` on every request. */
export function withHeaders(
  doFetch: typeof fetch,
  headers: readonly Header[],
): typeof fetch {
  if (headers.length === 0) return doFetch;
  return (input, init) => {
    const merged = new Headers(init?.headers);
    for (const { name, value } of headers) merged.set(name, value);
    return doFetch(input, { ...init, headers: merged });
  };
}

/**
 * Below this length a header value is only blanked out where it stands alone.
 * Length says nothing about whether a value is secret, but masking every
 * occurrence of, say, `1` would turn "got 401" into nonsense.
 */
export const MIN_REDACTED_LENGTH = 8;

const escapeRegExp = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * An error message with every header value blanked out. A thrown error is
 * printed verbatim, and nothing guarantees its text does not quote a header.
 *
 * A long value is masked wherever it appears. A short one is masked only as a
 * whole token (not inside a longer word or number), so a quoted credential of
 * `"1"` is hidden while the status in "got 401" stays readable.
 */
export function redact(text: string, headers: readonly Header[]): string {
  let out = text;
  for (const { value } of headers) {
    if (value.length === 0) continue;
    out =
      value.length >= MIN_REDACTED_LENGTH
        ? out.split(value).join("<hidden>")
        : out.replace(
            new RegExp(
              `(?<![A-Za-z0-9])${escapeRegExp(value)}(?![A-Za-z0-9])`,
              "g",
            ),
            "<hidden>",
          );
  }
  return out;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * The one line the entry file prints when `main` itself rejects. Headers are
 * re-read from argv only to blank their values out of the message.
 */
export function unexpectedErrorMessage(
  cause: unknown,
  argv: readonly string[] = [],
): string {
  let headers: Header[] = [];
  try {
    const parsed = parseArgs(argv);
    if (parsed.kind === "run") headers = parsed.options.headers;
  } catch {
    // Nothing to redact against; the message below is still one line.
  }
  const text = redact(errorText(cause), headers).replace(/\s+/g, " ").trim();
  return `conformance: unexpected error${text ? `: ${text}` : ""}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * SuperJSON's wire envelope: `{ json, meta? }` and nothing else. A list
 * response always carries `data`, so it can never be mistaken for one.
 */
export function isSuperJsonEnvelope(
  value: unknown,
): value is Parameters<typeof SuperJSON.deserialize>[0] {
  return (
    isRecord(value) &&
    "json" in value &&
    Object.keys(value).every((key) => key === "json" || key === "meta")
  );
}

/**
 * Accepts every encoding in use, and remembers which one it saw:
 *
 * 1. `Response.json(SuperJSON.stringify(payload))` — the bundled routes. The
 *    body is a JSON *string* holding the envelope, and it is the only form
 *    `superjsonParser` (the `DataTableRemote` default) reads.
 * 2. `Response.json(SuperJSON.serialize(payload))` — the envelope as an object.
 * 3. Plain JSON — the common case for a server not written in TypeScript.
 *
 * A string that is not a SuperJSON envelope is returned as the string, so the
 * shape check fails on it rather than this guessing what it meant.
 */
export function createAutoParser(): {
  parse: (response: Response) => Promise<unknown>;
  encoding: () => "json" | "superjson" | undefined;
} {
  let seen: "json" | "superjson" | undefined;
  return {
    parse: async (response) => {
      const body: unknown = await response.json();
      let envelope: unknown = body;
      if (typeof body === "string") {
        try {
          envelope = JSON.parse(body) as unknown;
        } catch {
          envelope = undefined;
        }
      }
      if (isSuperJsonEnvelope(envelope)) {
        seen = "superjson";
        return SuperJSON.deserialize(envelope);
      }
      seen ??= "json";
      return body;
    },
    encoding: () => seen,
  };
}

// ── Auth ────────────────────────────────────────────────────────────────────

/** A manifest's optional `auth` field, read defensively from the raw body. */
export type AuthHint =
  | { type: "none" }
  | { type: "bearer" }
  | { type: "apiKey"; header: string };

export function readAuthHint(manifest: unknown): AuthHint | undefined {
  if (!isRecord(manifest) || !isRecord(manifest.auth)) return undefined;
  const auth = manifest.auth;
  if (auth.type === "none" || auth.type === "bearer")
    return { type: auth.type };
  if (
    auth.type === "apiKey" &&
    typeof auth.header === "string" &&
    HEADER_NAME.test(auth.header)
  ) {
    return { type: "apiKey", header: auth.header };
  }
  return undefined;
}

/**
 * The hint for a manifest that is itself behind credentials: there is no body
 * to read `auth` from, so the scheme comes from `WWW-Authenticate` instead.
 */
export function authHintFromChallenge(
  header: string | null,
): AuthHint | undefined {
  const scheme = header?.trim().split(/\s+/)[0]?.toLowerCase();
  return scheme === "bearer" ? { type: "bearer" } : undefined;
}

export function isAuthStatus(status: number): boolean {
  return status === 401 || status === 403;
}

/** The message for a 401/403, naming the header to pass when the manifest says. */
export function credentialsMessage(
  status: number,
  hint: AuthHint | undefined,
  sentHeaders: readonly Header[],
): string {
  const example =
    hint?.type === "bearer"
      ? ' (this endpoint expects --header "Authorization: Bearer <token>")'
      : hint?.type === "apiKey"
        ? ` (this endpoint expects --header "${hint.header}: <key>")`
        : "";
  const sent =
    sentHeaders.length > 0
      ? `; sent ${sentHeaders.map((h) => h.name).join(", ")} but got ${status}`
      : ` (got ${status})`;
  return `endpoint requires credentials; pass --header${example}${sent}`;
}

/**
 * `runEndpointConformance` records a non-2xx as `"<status> <statusText>"`.
 * Rewrite the auth ones so they say what to do rather than just failing.
 */
export function explainAuthFailures(
  report: ConformanceReport,
  hint: AuthHint | undefined,
  sentHeaders: readonly Header[],
): ConformanceReport {
  return {
    ...report,
    checks: report.checks.map((check) => {
      if (check.status !== "fail" || !check.detail) return check;
      const status = /^(401|403)\b/.exec(check.detail);
      if (!status) return check;
      return {
        ...check,
        detail: credentialsMessage(Number(status[1]), hint, sentHeaders),
      };
    }),
  };
}

// ── Run ─────────────────────────────────────────────────────────────────────

export type CliReport = ConformanceReport & {
  manifestUrl: string;
  dataUrl: string;
  /** Header names sent — never values. */
  headers: string[];
  /** The response encoding the endpoint used, once one was read. */
  encoding?: "json" | "superjson";
  /** What `parseTableManifest` repaired or dropped. */
  manifestWarnings: string[];
  exitCode: ExitCode;
};

function check(
  id: string,
  description: string,
  status: ConformanceCheck["status"],
  detail?: string,
): ConformanceCheck {
  return { id, description, status, ...(detail ? { detail } : {}) };
}

const MANIFEST_FETCH = "returns the manifest as JSON";
const MANIFEST_VALID = "manifest passes parseTableManifest";

function finish(
  base: Omit<CliReport, keyof ConformanceReport | "exitCode">,
  checks: ConformanceCheck[],
): CliReport {
  const passed = checks.filter((c) => c.status === "pass").length;
  const failed = checks.filter((c) => c.status === "fail").length;
  const skipped = checks.filter((c) => c.status === "skip").length;
  const ok = failed === 0;
  return {
    ...base,
    checks,
    passed,
    failed,
    skipped,
    ok,
    exitCode: ok ? EXIT.ok : EXIT.failed,
  };
}

/**
 * Fetch and validate the manifest, then run the endpoint suite against it.
 * Never throws for a misbehaving endpoint: every failure is a check.
 */
export async function runConformanceCli(
  options: CliOptions,
  doFetch: typeof fetch = fetch,
): Promise<CliReport> {
  const dataUrl = resolveDataUrl(options.manifestUrl, options.dataUrl);
  const send = withHeaders(doFetch, options.headers);
  const timeoutMs = options.timeoutMs ?? DEFAULT_CONFORMANCE_TIMEOUT_MS;
  const manifestWarnings: string[] = [];
  const base = {
    manifestUrl: options.manifestUrl,
    dataUrl,
    headers: options.headers.map((h) => h.name),
    manifestWarnings,
  };
  const checks: ConformanceCheck[] = [];

  // ── Manifest ─────────────────────────────────────────────────────────────

  let raw: unknown;
  try {
    // Covers the body too: `response.json()` below reads through the same
    // aborting stream.
    const response = await send(options.manifestUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const detail = isAuthStatus(response.status)
        ? credentialsMessage(
            response.status,
            authHintFromChallenge(response.headers.get("www-authenticate")),
            options.headers,
          )
        : `${response.status} ${response.statusText}`.trim();
      checks.push(check("manifest", MANIFEST_FETCH, "fail", detail));
      return finish(base, checks);
    }
    raw = await response.json();
  } catch (cause) {
    const detail = redact(
      describeRequestError(cause, timeoutMs),
      options.headers,
    );
    checks.push(check("manifest", MANIFEST_FETCH, "fail", detail));
    return finish(base, checks);
  }
  checks.push(check("manifest", MANIFEST_FETCH, "pass"));

  let manifest: TableManifest;
  try {
    manifest = parseTableManifest(raw, {
      onWarning: (message) => manifestWarnings.push(message),
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    checks.push(check("manifest-valid", MANIFEST_VALID, "fail", detail));
    return finish(base, checks);
  }
  checks.push(
    check(
      "manifest-valid",
      MANIFEST_VALID,
      "pass",
      manifestWarnings.length > 0
        ? `${manifestWarnings.length} field(s) repaired or dropped`
        : undefined,
    ),
  );

  // ── Endpoint ─────────────────────────────────────────────────────────────

  const parser = createAutoParser();
  let report: ConformanceReport;
  try {
    report = await runEndpointConformance({
      url: dataUrl,
      manifest,
      fetch: send,
      parse: parser.parse,
      timeoutMs,
    });
  } catch (cause) {
    // The suite promises not to throw; this keeps that promise for whatever
    // it did not foresee, so the CLI still prints a report and exits 1.
    const detail = redact(errorText(cause), options.headers);
    return finish(base, [
      ...checks,
      check(
        "suite",
        "the endpoint checks run to completion",
        "fail",
        `the suite threw: ${detail}`,
      ),
    ]);
  }
  const explained = explainAuthFailures(
    report,
    readAuthHint(raw),
    options.headers,
  );
  const encoding = parser.encoding();

  return finish({ ...base, ...(encoding ? { encoding } : {}) }, [
    ...checks,
    // A failed request's detail is its error message, verbatim.
    ...explained.checks.map((c) =>
      c.detail ? { ...c, detail: redact(c.detail, options.headers) } : c,
    ),
  ]);
}

// ── Output ──────────────────────────────────────────────────────────────────

export function formatHuman(report: CliReport): string {
  const symbol = { pass: "PASS", fail: "FAIL", skip: "SKIP" } as const;
  const lines = [
    `manifest: ${report.manifestUrl}`,
    `data:     ${report.dataUrl}`,
  ];
  if (report.headers.length > 0) {
    lines.push(`headers:  ${report.headers.join(", ")} (values hidden)`);
  }
  if (report.encoding) lines.push(`encoding: ${report.encoding}`);
  lines.push("");
  for (const c of report.checks) {
    const head = `${symbol[c.status]}  ${c.id}: ${c.description}`;
    lines.push(c.detail ? `${head} — ${c.detail}` : head);
    if (c.status === "fail" && c.issues) {
      for (const issue of c.issues) {
        lines.push(
          `        ${issue.severity}: ${issue.path || "(root)"}: ${issue.message}`,
        );
      }
    }
  }
  for (const warning of report.manifestWarnings) {
    lines.push(`        manifest warning: ${warning}`);
  }
  lines.push(
    "",
    `${report.passed} passed, ${report.failed} failed, ${report.skipped} skipped`,
  );
  return lines.join("\n");
}

export function formatJson(report: CliReport): string {
  return JSON.stringify(report, null, 2);
}

export type Io = {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

/** The whole CLI: argv in, exit code out. */
export async function main(
  argv: readonly string[],
  io: Io,
  doFetch: typeof fetch = fetch,
): Promise<ExitCode> {
  const parsed = parseArgs(argv);
  if (parsed.kind === "help") {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  if (parsed.kind === "error") {
    io.stderr(`conformance: ${parsed.message}\n\n${USAGE}`);
    return EXIT.usage;
  }
  const report = await runConformanceCli(parsed.options, doFetch);
  io.stdout(parsed.options.json ? formatJson(report) : formatHuman(report));
  return report.exitCode;
}
