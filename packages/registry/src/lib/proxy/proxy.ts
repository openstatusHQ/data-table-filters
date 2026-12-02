/**
 * A same-origin proxy for a table endpoint that needs an API key.
 *
 * `<DataTableRemote />` fetches from the browser, so anything in
 * `transport.headers` is visible to whoever opens the page. A long-lived key has
 * to stay on the server: mount this handler in your app, point the table at it,
 * and it adds the key on the way out.
 *
 * The upstream URLs are fixed by configuration. The incoming request chooses
 * only between the data URL and the manifest URL (a trailing `/schema`) and
 * supplies the query string; it never influences the host or the path.
 *
 * Web-standard `Request → Response`, so it runs in Next.js route handlers,
 * Hono, Remix, Bun, Deno or Workers alike.
 */

export type TableProxyHeaders =
  | HeadersInit
  | ((request: Request) => HeadersInit | Promise<HeadersInit>);

export type TableProxyOptions = {
  /**
   * The upstream data endpoint, e.g. `https://api.example.com/orders`. An
   * absolute http(s) URL with no query string or fragment: the query string
   * is the browser's, forwarded verbatim.
   */
  upstream: string;
  /** The upstream manifest endpoint. Defaults to `${upstream}/schema`. */
  manifestUpstream?: string;
  /**
   * Headers added to every upstream request — the API key goes here. A
   * function is called per request, on the server, so it can read
   * `process.env` or a per-user token. Values are never logged or returned.
   */
  headers?: TableProxyHeaders;
  /**
   * Incoming request headers to forward upstream, by name. Nothing else from
   * the browser is forwarded except `accept` and `if-none-match`: not cookies,
   * not `authorization`. Hop-by-hop headers, `host` and `content-length` are
   * never forwarded, even when listed. Configured `headers` win over these.
   */
  forwardHeaders?: string[];
  /**
   * Runs before anything is sent upstream. Return `true` to proceed, `false`
   * for a 401, or a `Response` to return it as-is (a 403, a redirect).
   *
   * Without it, anyone who can reach the route can read the upstream data with
   * your key. Require a signed-in user here unless that data is public.
   *
   * When `authorize` is set, `forwardHeaders` is non-empty or `headers` is a
   * function, the response may be per-user, so the proxy replaces the
   * upstream `cache-control` with `private, no-store` to keep it out of
   * shared caches. Otherwise the upstream value passes through.
   */
  authorize?: (
    request: Request,
  ) => boolean | Response | Promise<boolean | Response>;
  /**
   * Deadline for the whole upstream exchange, in milliseconds, including
   * reading the body. On expiry the upstream request is aborted. If upstream
   * has not sent its response headers yet, the browser gets a 504; once they
   * have arrived the 200 is already on its way (the body is streamed, never
   * buffered), so the stream is cut short instead. `0` disables it (the
   * request then ends only when the client aborts or upstream answers).
   * Default `30000`.
   */
  timeoutMs?: number;
  /** Swappable `fetch`, for tests and for runtimes that wrap it. */
  fetch?: typeof fetch;
};

export type TableProxyHandler = (request: Request) => Promise<Response>;

export type TableProxyHandlers = {
  /**
   * Serves the manifest when the request path ends in `/schema`, the rows
   * otherwise — so one export can back both route files.
   */
  GET: TableProxyHandler;
  /** Always proxies to the data endpoint. */
  data: TableProxyHandler;
  /** Always proxies to the manifest endpoint. */
  manifest: TableProxyHandler;
};

/** Forwarded from the browser without being asked for. */
const DEFAULT_FORWARDED = ["accept", "if-none-match"];

/** Per-connection headers (RFC 9110 §7.6.1), never forwarded either way. */
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

/** Never copied from the browser, even when allow-listed. */
const NEVER_FORWARDED = new Set([...HOP_BY_HOP, "host", "content-length"]);

/**
 * Never copied from the upstream response. `content-encoding` and
 * `content-length` describe the bytes upstream sent, which `fetch` has already
 * decoded. `www-authenticate` would make the browser prompt for credentials
 * the proxy never forwards; CORS headers are the upstream's policy, not this
 * origin's.
 */
const STRIPPED_RESPONSE = new Set([
  ...HOP_BY_HOP,
  "set-cookie",
  "set-cookie2",
  "content-encoding",
  "content-length",
  "www-authenticate",
]);

const SCHEMA_SUFFIX = /\/schema\/?$/;

const DEFAULT_TIMEOUT_MS = 30_000;

/** Upstream redirects are never followed: the key would go along. */
function isRedirect(response: Response): boolean {
  return (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400 && response.status !== 304)
  );
}

function json(status: number, body: unknown, headers?: HeadersInit) {
  const response = new Response(JSON.stringify(body), { status, headers });
  response.headers.set("content-type", "application/json");
  return response;
}

/** Throws without echoing the value: it may be a URL with a token in it. */
function parseUpstream(value: string, option: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new TypeError(
      `createTableProxyHandler: \`${option}\` must be an absolute URL`,
    );
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new TypeError(
      `createTableProxyHandler: \`${option}\` must be an http(s) URL`,
    );
  }
  if (url.search || url.hash || value.includes("?") || value.includes("#")) {
    throw new TypeError(
      `createTableProxyHandler: \`${option}\` must not carry a query string or fragment — the browser's query string is forwarded in its place`,
    );
  }
  return url;
}

function upstreamHeaders(request: Request, allowlist: string[]): Headers {
  const headers = new Headers();
  for (const name of [...DEFAULT_FORWARDED, ...allowlist]) {
    const key = name.toLowerCase();
    if (NEVER_FORWARDED.has(key)) continue;
    const value = request.headers.get(key);
    if (value !== null) headers.set(key, value);
  }
  return headers;
}

function responseHeaders(upstream: Headers): Headers {
  // Headers named in `Connection` are hop-by-hop for this one response.
  const listed = (upstream.get("connection") ?? "")
    .split(",")
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean);

  const headers = new Headers();
  upstream.forEach((value, name) => {
    const key = name.toLowerCase();
    if (STRIPPED_RESPONSE.has(key) || listed.includes(key)) return;
    if (key.startsWith("access-control-")) return;
    headers.append(key, value);
  });
  return headers;
}

/**
 * Proxies a table's data and manifest requests to a fixed upstream, adding
 * server-side headers.
 *
 * @example
 * // app/api/orders/route.ts — serves rows
 * import { createTableProxyHandler } from "@/lib/proxy";
 *
 * export const { GET } = createTableProxyHandler({
 *   upstream: "https://api.example.com/orders",
 *   headers: () => ({ authorization: `Bearer ${process.env.ORDERS_API_KEY}` }),
 *   authorize: async () => !!(await getSession()),
 * });
 *
 * // app/api/orders/schema/route.ts — serves the manifest
 * export { GET } from "../route";
 */
export function createTableProxyHandler(
  options: TableProxyOptions,
): TableProxyHandlers {
  const dataUrl = parseUpstream(options.upstream, "upstream");
  let manifestUrl: URL;
  if (options.manifestUpstream !== undefined) {
    manifestUrl = parseUpstream(options.manifestUpstream, "manifestUpstream");
  } else {
    manifestUrl = new URL(dataUrl);
    manifestUrl.pathname = `${dataUrl.pathname.replace(/\/$/, "")}/schema`;
  }
  const allowlist = options.forwardHeaders ?? [];
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new TypeError(
      "createTableProxyHandler: `timeoutMs` must be a non-negative number of milliseconds (0 disables the timeout)",
    );
  }
  // The response may differ per user, so no shared cache may keep it.
  const perUser =
    options.authorize !== undefined ||
    allowlist.length > 0 ||
    typeof options.headers === "function";

  async function proxy(request: Request, target: URL): Promise<Response> {
    if (request.method !== "GET") {
      return json(405, { error: "Method not allowed" }, { allow: "GET" });
    }

    if (options.authorize) {
      const verdict = await options.authorize(request);
      if (verdict instanceof Response) return verdict;
      if (verdict !== true) return json(401, { error: "Unauthorized" });
    }

    // Only the query string crosses over. `search` never holds a fragment, and
    // assigning it cannot change the host or the path of `url`.
    const url = new URL(target);
    url.search = new URL(request.url).search;

    const headers = upstreamHeaders(request, allowlist);
    const configured =
      typeof options.headers === "function"
        ? await options.headers(request)
        : options.headers;
    new Headers(configured).forEach((value, name) => headers.set(name, value));

    const deadline = timeoutMs > 0 ? AbortSignal.timeout(timeoutMs) : null;
    const signal = deadline
      ? AbortSignal.any([request.signal, deadline])
      : request.signal;

    // Neither the URL (its query may be sensitive) nor an error's cause (it
    // may quote the request) is safe to hand to the browser.
    let upstream: Response;
    try {
      upstream = await (options.fetch ?? fetch)(url, {
        method: "GET",
        headers,
        // A redirect would carry the key to wherever it points, so it is
        // never followed: "manual" hands it back and it is refused below.
        redirect: "manual",
        signal,
      });
    } catch {
      if (deadline?.aborted && !request.signal.aborted) {
        return json(504, {
          error: "Gateway timeout",
          message: "The upstream table endpoint did not respond in time.",
        });
      }
      return json(502, {
        error: "Bad gateway",
        message: "The upstream table endpoint could not be reached.",
      });
    }

    if (isRedirect(upstream)) {
      await upstream.body?.cancel().catch(() => {});
      return json(502, {
        error: "Bad gateway",
        message:
          "The upstream table endpoint answered with a redirect, which the proxy does not follow. Check the configured upstream URL.",
      });
    }

    const outgoing = responseHeaders(upstream.headers);
    if (perUser) outgoing.set("cache-control", "private, no-store");

    return new Response(upstream.body, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: outgoing,
    });
  }

  const data: TableProxyHandler = (request) => proxy(request, dataUrl);
  const manifest: TableProxyHandler = (request) => proxy(request, manifestUrl);
  const GET: TableProxyHandler = (request) =>
    SCHEMA_SUFFIX.test(new URL(request.url).pathname)
      ? manifest(request)
      : data(request);

  return { GET, data, manifest };
}
