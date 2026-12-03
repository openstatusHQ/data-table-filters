import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { createTableProxyHandler, type TableProxyOptions } from "./index";

const SECRET = "sk_live_super_secret";
const UPSTREAM = "https://api.example.com/orders";

type Call = { url: URL; init: RequestInit; headers: Headers };

/** A stubbed `fetch` that records each call and answers with `respond`. */
function stubFetch(respond: () => Response | Promise<Response> = ok) {
  const calls: Call[] = [];
  const fetchStub = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : input);
      calls.push({
        url,
        init: init ?? {},
        headers: new Headers(init?.headers),
      });
      return respond();
    },
  );
  return { fetch: fetchStub as unknown as typeof fetch, calls };
}

function ok() {
  return new Response(JSON.stringify({ data: [], meta: {} }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function setup(
  options: Partial<TableProxyOptions> = {},
  respond?: () => Response | Promise<Response>,
) {
  const stub = stubFetch(respond);
  const handlers = createTableProxyHandler({
    upstream: UPSTREAM,
    headers: () => ({ authorization: `Bearer ${SECRET}` }),
    fetch: stub.fetch,
    ...options,
  });
  return { ...handlers, calls: stub.calls, fetchStub: stub.fetch };
}

function request(path: string, init?: RequestInit) {
  return new Request(`https://app.example.com${path}`, init);
}

describe("createTableProxyHandler", () => {
  describe("routing", () => {
    it("forwards the query string verbatim to the data endpoint", async () => {
      const { GET, calls } = setup();
      await GET(
        request("/api/orders?status=paid,refunded&sort=date.desc&cursor=17"),
      );

      expect(calls).toHaveLength(1);
      expect(calls[0].url.origin + calls[0].url.pathname).toBe(UPSTREAM);
      expect(calls[0].url.search).toBe(
        "?status=paid,refunded&sort=date.desc&cursor=17",
      );
    });

    it("routes a trailing /schema to the manifest endpoint", async () => {
      const { GET, calls } = setup();
      await GET(request("/api/orders/schema?tenant=a"));
      await GET(request("/api/orders/schema/"));

      expect(calls[0].url.href).toBe(`${UPSTREAM}/schema?tenant=a`);
      expect(calls[1].url.href).toBe(`${UPSTREAM}/schema`);
    });

    it("uses manifestUpstream when given", async () => {
      const { GET, calls } = setup({
        manifestUpstream: "https://meta.example.com/v2/orders-manifest",
      });
      await GET(request("/api/orders/schema"));
      expect(calls[0].url.href).toBe(
        "https://meta.example.com/v2/orders-manifest",
      );
    });

    it("exposes explicit data and manifest handlers", async () => {
      const { data, manifest, calls } = setup();
      // `data` ignores the suffix; `manifest` ignores its absence.
      await data(request("/whatever/schema?a=1"));
      await manifest(request("/whatever?b=2"));
      expect(calls[0].url.href).toBe(`${UPSTREAM}?a=1`);
      expect(calls[1].url.href).toBe(`${UPSTREAM}/schema?b=2`);
    });

    it("tolerates a trailing slash on upstream", async () => {
      const { manifest, calls } = setup({ upstream: `${UPSTREAM}/` });
      await manifest(request("/api/orders/schema"));
      expect(calls[0].url.href).toBe(`${UPSTREAM}/schema`);
    });
  });

  describe("fixed upstream", () => {
    it.each([
      "/api/orders?url=https://evil.example.com/steal",
      "/api/orders?@evil.example.com",
      "/api/orders/..%2F..%2Fadmin",
      "/api/orders/../../admin/users",
      "/api/orders?a=1%23fragment&b=%2F..%2Fadmin",
      "/api/orders/https://evil.example.com/schema",
      "//evil.example.com/api/orders",
    ])("cannot be steered by %s", async (path) => {
      const { GET, calls } = setup();
      await GET(request(path));

      expect(calls).toHaveLength(1);
      const { url } = calls[0];
      expect(url.host).toBe("api.example.com");
      expect(url.protocol).toBe("https:");
      expect(["/orders", "/orders/schema"]).toContain(url.pathname);
      expect(url.hash).toBe("");
    });

    it("ignores a Host header naming another server", async () => {
      const { GET, calls } = setup();
      await GET(request("/api/orders", { headers: { host: "evil.com" } }));
      expect(calls[0].url.host).toBe("api.example.com");
      expect(calls[0].headers.get("host")).toBeNull();
    });

    it.each([
      ["a relative path", "/orders"],
      ["a non-http protocol", "file:///etc/passwd"],
      ["a query string", `${UPSTREAM}?api_key=${SECRET}`],
      ["an empty query string", `${UPSTREAM}?`],
      ["a fragment", `${UPSTREAM}#x`],
    ])("rejects an upstream with %s, without echoing it", (_label, value) => {
      expect(() => createTableProxyHandler({ upstream: value })).toThrow(
        TypeError,
      );
      try {
        createTableProxyHandler({ upstream: value });
      } catch (error) {
        expect(String(error)).not.toContain(value);
        expect(String(error)).not.toContain(SECRET);
      }
    });

    it("validates manifestUpstream the same way", () => {
      expect(() =>
        createTableProxyHandler({
          upstream: UPSTREAM,
          manifestUpstream: "javascript:alert(1)",
        }),
      ).toThrow(TypeError);
    });
  });

  describe("request headers", () => {
    it("adds the configured headers upstream and never echoes them", async () => {
      const { GET, calls } = setup(
        {},
        () =>
          new Response("nope", {
            status: 500,
            headers: { "content-type": "text/plain" },
          }),
      );
      const response = await GET(request("/api/orders"));

      expect(calls[0].headers.get("authorization")).toBe(`Bearer ${SECRET}`);
      response.headers.forEach((value) => {
        expect(value).not.toContain(SECRET);
      });
      expect(await response.text()).not.toContain(SECRET);
    });

    it("accepts a plain HeadersInit", async () => {
      const { GET, calls } = setup({ headers: [["x-api-key", SECRET]] });
      await GET(request("/api/orders"));
      expect(calls[0].headers.get("x-api-key")).toBe(SECRET);
    });

    it("evaluates a headers function per request, with the request", async () => {
      let n = 0;
      const seen: string[] = [];
      const { GET, calls } = setup({
        headers: async (incoming) => {
          seen.push(new URL(incoming.url).search);
          return { "x-api-key": `key-${++n}` };
        },
      });
      await GET(request("/api/orders?a=1"));
      await GET(request("/api/orders?a=2"));

      expect(calls.map((call) => call.headers.get("x-api-key"))).toEqual([
        "key-1",
        "key-2",
      ]);
      expect(seen).toEqual(["?a=1", "?a=2"]);
    });

    it("does not forward the browser's cookies or Authorization by default", async () => {
      const { GET, calls } = setup({ headers: undefined });
      await GET(
        request("/api/orders", {
          headers: {
            cookie: "session=abc",
            authorization: "Bearer user-token",
            "x-forwarded-for": "10.0.0.1",
            accept: "application/json",
            "if-none-match": '"abc"',
          },
        }),
      );

      const sent = calls[0].headers;
      expect(sent.get("cookie")).toBeNull();
      expect(sent.get("authorization")).toBeNull();
      expect(sent.get("x-forwarded-for")).toBeNull();
      expect(sent.get("accept")).toBe("application/json");
      expect(sent.get("if-none-match")).toBe('"abc"');
    });

    it("forwards allow-listed headers, case-insensitively", async () => {
      const { GET, calls } = setup({
        headers: undefined,
        forwardHeaders: ["Authorization", "X-Tenant"],
      });
      await GET(
        request("/api/orders", {
          headers: {
            authorization: "Bearer user-token",
            "x-tenant": "acme",
            cookie: "session=abc",
          },
        }),
      );

      const sent = calls[0].headers;
      expect(sent.get("authorization")).toBe("Bearer user-token");
      expect(sent.get("x-tenant")).toBe("acme");
      expect(sent.get("cookie")).toBeNull();
    });

    it("lets configured headers win over forwarded ones", async () => {
      const { GET, calls } = setup({ forwardHeaders: ["authorization"] });
      await GET(
        request("/api/orders", {
          headers: { authorization: "Bearer user-token" },
        }),
      );
      expect(calls[0].headers.get("authorization")).toBe(`Bearer ${SECRET}`);
    });

    it("never forwards hop-by-hop headers, even when allow-listed", async () => {
      const { GET, calls } = setup({
        forwardHeaders: ["connection", "upgrade", "proxy-authorization"],
      });
      await GET(
        request("/api/orders", {
          headers: { upgrade: "websocket", "proxy-authorization": "Basic x" },
        }),
      );
      expect(calls[0].headers.get("upgrade")).toBeNull();
      expect(calls[0].headers.get("proxy-authorization")).toBeNull();
    });

    it("never follows redirects and propagates the caller's abort", async () => {
      const { GET, calls } = setup();
      const controller = new AbortController();
      await GET(request("/api/orders", { signal: controller.signal }));
      expect(calls[0].init.redirect).toBe("manual");
      expect(calls[0].init.method).toBe("GET");
      const sent = calls[0].init.signal;
      expect(sent).toBeInstanceOf(AbortSignal);
      expect(sent?.aborted).toBe(false);
      controller.abort();
      expect(sent?.aborted).toBe(true);
    });
  });

  describe("response", () => {
    it("passes status, body and content-type through", async () => {
      const body = JSON.stringify({ data: [{ id: 1 }], meta: {} });
      const { GET } = setup(
        // Static headers, no authorize, no forwardHeaders: not per-user.
        { headers: { "x-api-key": SECRET } },
        () =>
          new Response(body, {
            status: 200,
            headers: {
              "content-type": "application/json; charset=utf-8",
              etag: '"v1"',
              "cache-control": "no-cache",
            },
          }),
      );
      const response = await GET(request("/api/orders"));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe(
        "application/json; charset=utf-8",
      );
      expect(response.headers.get("etag")).toBe('"v1"');
      expect(response.headers.get("cache-control")).toBe("no-cache");
      expect(await response.text()).toBe(body);
    });

    it("passes a 304 through with no body", async () => {
      const { GET } = setup(
        {},
        () => new Response(null, { status: 304, headers: { etag: '"v1"' } }),
      );
      const response = await GET(request("/api/orders/schema"));
      expect(response.status).toBe(304);
      expect(response.headers.get("etag")).toBe('"v1"');
    });

    it("strips set-cookie, hop-by-hop, encoding and CORS headers", async () => {
      const upstreamHeaders = new Headers({
        "content-type": "application/json",
        "set-cookie": "upstream_session=xyz; Path=/",
        connection: "keep-alive, x-internal",
        "keep-alive": "timeout=5",
        "x-internal": "drop-me",
        "content-encoding": "gzip",
        "access-control-allow-origin": "*",
        "www-authenticate": 'Basic realm="upstream"',
        "x-request-id": "keep-me",
      });
      const { GET } = setup(
        {},
        () => new Response("{}", { status: 200, headers: upstreamHeaders }),
      );
      const response = await GET(request("/api/orders"));

      for (const name of [
        "set-cookie",
        "connection",
        "keep-alive",
        "x-internal",
        "content-encoding",
        "access-control-allow-origin",
        "www-authenticate",
      ]) {
        expect(response.headers.get(name), name).toBeNull();
      }
      expect(response.headers.get("x-request-id")).toBe("keep-me");
    });

    it.each([401, 403])(
      "passes an upstream %i through as-is",
      async (status) => {
        const body = JSON.stringify({ error: "invalid key" });
        const { GET } = setup(
          {},
          () =>
            new Response(body, {
              status,
              headers: { "content-type": "application/json" },
            }),
        );
        const response = await GET(request("/api/orders"));

        expect(response.status).toBe(status);
        expect(response.headers.get("content-type")).toBe("application/json");
        expect(await response.text()).toBe(body);
      },
    );

    it("turns a network failure into a 502 that leaks nothing", async () => {
      const { GET } = setup(
        {
          upstream: "https://internal.example.com/orders",
          headers: { "x-api-key": SECRET },
        },
        () => {
          throw new TypeError(
            `fetch failed: https://internal.example.com/orders?token=abc ${SECRET}`,
          );
        },
      );
      const response = await GET(request("/api/orders?token=abc"));

      expect(response.status).toBe(502);
      expect(response.headers.get("content-type")).toBe("application/json");
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ error: "Bad gateway" });
      expect(text).not.toContain("internal.example.com");
      expect(text).not.toContain("token");
      expect(text).not.toContain(SECRET);
    });

    it("does not log", async () => {
      const spies = (["log", "info", "warn", "error", "debug"] as const).map(
        (method) => vi.spyOn(console, method).mockImplementation(() => {}),
      );
      const { GET } = setup({}, () => {
        throw new Error("down");
      });
      await GET(request("/api/orders"));
      await setup().GET(request("/api/orders"));
      try {
        for (const spy of spies) expect(spy).not.toHaveBeenCalled();
      } finally {
        for (const spy of spies) spy.mockRestore();
      }
    });
  });

  describe("cache-control", () => {
    const shared = () =>
      new Response("{}", {
        status: 200,
        headers: {
          "content-type": "application/json",
          "cache-control": "public, s-maxage=600",
        },
      });

    it("passes upstream cache-control through when nothing is per-user", async () => {
      const { GET } = setup({ headers: { "x-api-key": SECRET } }, shared);
      const response = await GET(request("/api/orders"));
      expect(response.headers.get("cache-control")).toBe(
        "public, s-maxage=600",
      );
    });

    it("passes through with no headers option at all", async () => {
      const { GET } = setup({ headers: undefined }, shared);
      const response = await GET(request("/api/orders"));
      expect(response.headers.get("cache-control")).toBe(
        "public, s-maxage=600",
      );
    });

    it.each<[string, Partial<TableProxyOptions>]>([
      ["authorize is set", { headers: undefined, authorize: () => true }],
      [
        "forwardHeaders is non-empty",
        { headers: undefined, forwardHeaders: ["x-tenant"] },
      ],
      ["headers is a function", { headers: () => ({ "x-api-key": SECRET }) }],
    ])("forces private, no-store when %s", async (_label, options) => {
      const { GET } = setup(options, shared);
      const response = await GET(request("/api/orders"));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    });

    it("sets private, no-store even when upstream sends no cache-control", async () => {
      const { GET } = setup({ authorize: () => true });
      const response = await GET(request("/api/orders/schema"));
      expect(response.headers.get("cache-control")).toBe("private, no-store");
    });
  });

  describe("timeout", () => {
    /** Answers only when aborted, like a hung upstream. */
    function hang(): typeof fetch {
      return ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        })) as typeof fetch;
    }

    it("answers a hung upstream with a 504 that leaks nothing", async () => {
      const { GET } = createTableProxyHandler({
        upstream: "https://internal.example.com/orders",
        headers: { "x-api-key": SECRET },
        fetch: hang(),
        timeoutMs: 20,
      });
      const response = await GET(request("/api/orders?token=abc"));

      expect(response.status).toBe(504);
      expect(response.headers.get("content-type")).toBe("application/json");
      const text = await response.text();
      expect(JSON.parse(text)).toMatchObject({ error: "Gateway timeout" });
      expect(text).not.toContain("internal.example.com");
      expect(text).not.toContain("token");
      expect(text).not.toContain(SECRET);
    });

    it("defaults to 30 seconds", async () => {
      const spy = vi.spyOn(AbortSignal, "timeout");
      try {
        await setup().GET(request("/api/orders"));
        expect(spy).toHaveBeenCalledWith(30_000);
      } finally {
        spy.mockRestore();
      }
    });

    it("is disabled by 0: only the caller's signal is passed", async () => {
      const spy = vi.spyOn(AbortSignal, "timeout");
      try {
        const controller = new AbortController();
        const { GET, calls } = setup({ timeoutMs: 0 });
        await GET(request("/api/orders", { signal: controller.signal }));
        expect(spy).not.toHaveBeenCalled();
        const sent = calls[0].init.signal;
        expect(sent?.aborted).toBe(false);
        controller.abort();
        expect(sent?.aborted).toBe(true);
      } finally {
        spy.mockRestore();
      }
    });

    it("answers a caller abort with a 502, not a 504", async () => {
      const controller = new AbortController();
      const { GET } = createTableProxyHandler({
        upstream: UPSTREAM,
        fetch: hang(),
        timeoutMs: 10_000,
      });
      const pending = GET(
        request("/api/orders", { signal: controller.signal }),
      );
      controller.abort();
      expect((await pending).status).toBe(502);
    });

    it("cuts a body that stalls after the headers short: the 200 is already sent", async () => {
      // A real server and the real `fetch`, so the abort behaves as in production.
      const server = createServer((_req, res) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"data":[');
        // …and never finishes the body.
      });
      await new Promise<void>((resolve) =>
        server.listen(0, "127.0.0.1", resolve),
      );
      try {
        const { port } = server.address() as AddressInfo;
        const { GET } = createTableProxyHandler({
          upstream: `http://127.0.0.1:${port}/orders`,
          headers: { "x-api-key": SECRET },
          timeoutMs: 200,
        });
        const response = await GET(request("/api/orders"));

        expect(response.status).toBe(200);
        await expect(response.text()).rejects.toThrow();
      } finally {
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });

    it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
      "rejects timeoutMs %s",
      (timeoutMs) => {
        expect(() =>
          createTableProxyHandler({ upstream: UPSTREAM, timeoutMs }),
        ).toThrow(TypeError);
      },
    );
  });

  describe("redirect", () => {
    it.each([300, 301, 302, 303, 307, 308])(
      "turns an upstream %i into a 502 that names the redirect, not the URL",
      async (status) => {
        const { GET } = setup(
          {},
          () =>
            new Response(null, {
              status,
              headers: {
                location: `https://login.example.com/sso?token=${SECRET}`,
              },
            }),
        );
        const response = await GET(request("/api/orders"));

        expect(response.status).toBe(502);
        expect(response.headers.get("location")).toBeNull();
        const text = await response.text();
        const body = JSON.parse(text) as { error: string; message: string };
        expect(body.error).toBe("Bad gateway");
        expect(body.message).toMatch(/redirect/i);
        expect(text).not.toContain("login.example.com");
        expect(text).not.toContain(SECRET);
      },
    );
  });

  describe("method", () => {
    it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])(
      "answers %s with 405 and no upstream call",
      async (method) => {
        const { GET, calls } = setup();
        const response = await GET(request("/api/orders", { method }));
        expect(response.status).toBe(405);
        expect(response.headers.get("allow")).toBe("GET");
        expect(calls).toHaveLength(0);
      },
    );
  });

  describe("authorize", () => {
    it("runs before the upstream call and proceeds on true", async () => {
      const order: string[] = [];
      const { GET } = setup(
        {
          authorize: async () => {
            order.push("authorize");
            return true;
          },
        },
        () => {
          order.push("fetch");
          return ok();
        },
      );
      const response = await GET(request("/api/orders"));
      expect(response.status).toBe(200);
      expect(order).toEqual(["authorize", "fetch"]);
    });

    it("answers false with a 401 and never calls upstream", async () => {
      const { GET, calls } = setup({ authorize: () => false });
      const response = await GET(request("/api/orders"));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "Unauthorized" });
      expect(calls).toHaveLength(0);
    });

    it("returns a Response from the hook as-is", async () => {
      const forbidden = new Response("forbidden", { status: 403 });
      const { GET, calls } = setup({ authorize: async () => forbidden });
      const response = await GET(request("/api/orders"));
      expect(response).toBe(forbidden);
      expect(calls).toHaveLength(0);
    });

    it("receives the incoming request", async () => {
      const authorize = vi.fn(
        (incoming: Request) => incoming.headers.get("cookie") === "session=ok",
      );
      const { GET } = setup({ authorize });
      const denied = await GET(request("/api/orders"));
      const allowed = await GET(
        request("/api/orders", { headers: { cookie: "session=ok" } }),
      );
      expect(denied.status).toBe(401);
      expect(allowed.status).toBe(200);
    });
  });
});
