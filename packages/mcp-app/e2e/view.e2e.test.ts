import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createTableMCPHandlerFromManifest } from "@dtf/registry/lib/mcp";
import { col } from "@dtf/registry/lib/table-schema/col";
import { createTableSchema } from "@dtf/registry/lib/table-schema/index";
import { createTableManifest } from "@dtf/registry/lib/table-schema/manifest";
import {
  chromium,
  type Browser,
  type FrameLocator,
  type Page,
} from "playwright";
import { createServer as createViteServer, type ViteDevServer } from "vite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * The built view in a real browser, the way an MCP Apps host runs it: the
 * test host (host/) calls `query_table` on an MCP route, renders the view in
 * a sandboxed iframe and forwards its tool calls. The route reads from an
 * in-memory upstream, so nothing leaves the machine.
 *
 * Run after `build:view`: it loads dist/index.html, the file that ships.
 */

const STATUSES = ["shipped", "pending", "cancelled"] as const;
const tableSchema = createTableSchema({
  id: col.string().label("Order").notFilterable(),
  product: col.string().label("Product").filterable("input"),
  status: col.enum(STATUSES).label("Status").filterable("checkbox"),
  price: col.number().label("Price").sortable(),
});
const manifest = createTableManifest({
  schema: tableSchema,
  primaryKey: "id",
  capabilities: { facets: true, totalRowCount: true, filterRowCount: true },
});

const ROWS = Array.from({ length: 30 }, (_, i) => ({
  id: `ORD-${1000 + i}`,
  product: `Product ${i}`,
  status: STATUSES[i % 3]!,
  price: (i * 37) % 100,
}));

/** A list endpoint with an offset cursor, filtering on `status` only. */
function list(params: URLSearchParams) {
  const statuses = params.get("status")?.split(",");
  const filtered = ROWS.filter(
    (row) => !statuses || statuses.includes(row.status),
  );
  const [sortId, sortDir] = (params.get("sort") ?? "").split(".");
  const sorted =
    sortId === "price"
      ? [...filtered].sort((a, b) =>
          sortDir === "desc" ? b.price - a.price : a.price - b.price,
        )
      : filtered;
  const offset = Number(params.get("cursor") ?? 0);
  const size = Number(params.get("size") ?? 10);
  const data = sorted.slice(offset, offset + size);
  const next = offset + data.length;
  return {
    data,
    meta: {
      totalRowCount: ROWS.length,
      filterRowCount: filtered.length,
      facets: {
        status: {
          rows: STATUSES.map((value) => ({
            value,
            total: ROWS.filter((row) => row.status === value).length,
          })),
          total: ROWS.length,
        },
      },
    },
    nextCursor: next < sorted.length ? next : null,
    prevCursor: null,
  };
}

const upstream: typeof fetch = async (input) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith("/schema")) return Response.json(manifest);
  return Response.json(list(url.searchParams));
};

const html = readFileSync(
  new URL("../dist/index.html", import.meta.url),
  "utf8",
);
const handler = createTableMCPHandlerFromManifest({
  manifestUrl: "https://upstream.invalid/orders/schema",
  fetch: upstream,
  app: { html },
});

let mcp: Server;
let vite: ViteDevServer;
let browser: Browser;
let page: Page;
let hostUrl: string;
const errors: string[] = [];

beforeAll(async () => {
  mcp = createHttpServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const response = await handler(
      new Request(`http://localhost${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
      }),
    );
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  });
  await new Promise<void>((resolve) => mcp.listen(0, "127.0.0.1", resolve));
  const { port } = mcp.address() as AddressInfo;

  process.env.MCP_URL = `http://127.0.0.1:${port}/mcp`;
  vite = await createViteServer({
    configFile: new URL("../host/vite.config.ts", import.meta.url).pathname,
    server: { port: 0 },
    logLevel: "error",
  });
  await vite.listen();
  hostUrl = vite.resolvedUrls!.local[0]!;

  browser = await chromium.launch();
  page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  page.on("pageerror", (error) => errors.push(error.message));
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  await new Promise((resolve) => mcp?.close(resolve));
});

async function open(args: Record<string, unknown>): Promise<FrameLocator> {
  await page.goto(hostUrl);
  await page.fill("#args", JSON.stringify(args));
  await page.click("button");
  const frame = page.frameLocator("iframe");
  await frame.locator("table tbody tr").first().waitFor({ timeout: 30_000 });
  return frame;
}

function count(frame: FrameLocator) {
  return frame
    .getByText(/row\(s\) filtered/)
    .first()
    .innerText();
}

describe("the table view in an MCP Apps host", () => {
  it("starts from the agent's filters", async () => {
    const frame = await open({ filters: { status: ["shipped"] } });
    await expect.poll(() => count(frame)).toBe("10 of 30 row(s) filtered");
    const first = await frame.locator("table tbody tr").first().innerText();
    expect(first).toContain("shipped");
  });

  it("pages through the server once the agent filter is reset", async () => {
    const frame = await open({ filters: { status: ["pending"] } });
    await frame.getByRole("button", { name: "Reset" }).first().click();
    await expect.poll(() => count(frame)).toBe("30 of 30 row(s) filtered");
    // Ten rows a page: the rest arrive as the person scrolls.
    await frame.locator("table tbody tr").first().hover();
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, 2000);
          return frame.getByText("ORD-1029").count();
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
  });

  it("applies a filter the person picks", async () => {
    const frame = await open({ filters: {} });
    await expect.poll(() => count(frame)).toBe("30 of 30 row(s) filtered");
    await frame.getByRole("button", { name: "Status", exact: true }).click();
    await frame
      .getByRole("checkbox", { name: /cancelled/ })
      .first()
      .click();
    await expect.poll(() => count(frame)).toBe("10 of 30 row(s) filtered");
    // The first cancelled order, where the unfiltered list starts at 1000.
    await expect
      .poll(() => frame.locator("table tbody tr").first().innerText())
      .toContain("ORD-1002");
  });

  it("sorts through the server", async () => {
    const frame = await open({ filters: {} });
    await frame
      .locator("thead")
      .getByRole("button", { name: "Price", exact: true })
      .click();
    // Highest price first: ORD-1027 costs 99.
    await expect
      .poll(() => frame.locator("table tbody tr").first().innerText())
      .toContain("ORD-1027");
  });

  it("opens a row in the sheet", async () => {
    const frame = await open({ filters: {} });
    await frame.locator("table tbody tr").first().click();
    await expect
      .poll(() => frame.getByRole("dialog").first().innerText())
      .toContain("ORD-1000");
  });

  it("logs no page errors", () => {
    expect(errors).toEqual([]);
  });
});
