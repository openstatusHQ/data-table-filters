import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { describe, expect, it, vi } from "vitest";
import { createTableMCPHandler } from "../server";

const LEVELS = ["error", "warn", "info"] as const;
const REGIONS = ["ams", "fra"] as const;

const schema = createSchema({
  level: field.array(field.stringLiteral(LEVELS)),
  host: field.string(),
  latency: field.array(field.number()).delimiter("-"),
  regions: field.array(field.stringLiteral(REGIONS)),
  date: field.array(field.timestamp()).delimiter("-"),
});

const mockRows = [
  { id: 1, level: "error", host: "api.example.com", latency: 200 },
  { id: 2, level: "info", host: "web.example.com", latency: 50 },
];

const mockGetData = vi.fn(async (_opts: any) => ({
  rows: mockRows,
  total: 2,
  facets: {
    level: {
      rows: [
        { value: "error", total: 1 },
        { value: "info", total: 1 },
      ],
      total: 2,
    },
  },
}));

function createHandler(overrides?: { getData?: typeof mockGetData }) {
  return createTableMCPHandler({
    schema: schema.definition,
    description: "Test table",
    getData: overrides?.getData ?? mockGetData,
  });
}

function jsonRpcRequest(method: string, params?: unknown) {
  return new Request("http://localhost/api/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params,
    }),
  });
}

async function callHandler(
  handler: ReturnType<typeof createHandler>,
  method: string,
  params?: unknown,
) {
  const res = await handler(jsonRpcRequest(method, params));
  return res.json();
}

describe("createTableMCPHandler", () => {
  describe("transport", () => {
    // Routes export the handler as GET for spec compliance, but this server
    // sends nothing on the standalone SSE stream and closes itself as soon as
    // the response is returned — an open stream would arrive already at EOF.
    it("answers GET with 405 rather than a stream that is already closed", async () => {
      const response = await createHandler()(
        new Request("http://localhost/api/mcp", {
          method: "GET",
          headers: { Accept: "text/event-stream" },
        }),
      );

      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST, DELETE");
      expect(response.headers.get("content-type")).toBe("application/json");
      expect(await response.json()).toMatchObject({
        jsonrpc: "2.0",
        error: { code: -32000 },
      });
    });
  });

  describe("initialize", () => {
    it("returns server info and capabilities", async () => {
      const handler = createHandler();
      const body = await callHandler(handler, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      expect(body.result.serverInfo.name).toBe("data-table");
      expect(body.result.capabilities.tools).toBeDefined();
    });

    it("uses custom name when provided", async () => {
      const handler = createTableMCPHandler({
        schema: schema.definition,
        description: "Test",
        name: "my-logs",
        getData: mockGetData,
      });
      const body = await callHandler(handler, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      expect(body.result.serverInfo.name).toBe("my-logs");
    });
  });

  describe("tools/list", () => {
    it("returns query_table tool with auto-generated schema", async () => {
      const handler = createHandler();
      // Must initialize first
      await callHandler(handler, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      // New handler for tools/list (stateless = fresh per request)
      const handler2 = createHandler();
      await callHandler(handler2, "initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "test", version: "1.0.0" },
      });
      const body = await callHandler(createHandler(), "tools/list");
      const tools = body.result.tools;
      expect(tools).toHaveLength(1);
      expect(tools[0].name).toBe("query_table");
      expect(tools[0].description).toBe("Test table");

      // Check filter schema has the right fields
      const filterProps = tools[0].inputSchema.properties.filters.properties;
      expect(filterProps.level).toBeDefined();
      expect(filterProps.host).toBeDefined();
      expect(filterProps.latency).toBeDefined();
      expect(filterProps.regions).toBeDefined();
      expect(filterProps.date).toBeDefined();

      // Check enum values are present
      expect(filterProps.level.items.enum).toEqual(["error", "warn", "info"]);
      expect(filterProps.regions.items.enum).toEqual(["ams", "fra"]);
    });
  });

  describe("tools/call - query_table", () => {
    it("returns json format by default", async () => {
      mockGetData.mockClear();
      const handler = createHandler();
      const body = await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {},
      });
      const content = JSON.parse(body.result.content[0].text);
      expect(content.rows).toEqual(mockRows);
      expect(content.total).toBe(2);
    });

    it("returns metadata format with facets", async () => {
      const handler = createHandler();
      const body = await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: { format: "metadata" },
      });
      const content = JSON.parse(body.result.content[0].text);
      expect(content.total).toBe(2);
      expect(content.facets.level).toBeDefined();
      expect(content.facets.level.rows).toHaveLength(2);
      // metadata format should not include rows
      expect(content.rows).toBeUndefined();
    });

    it("passes filters to getData", async () => {
      mockGetData.mockClear();
      const handler = createHandler();
      await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {
          filters: { level: ["error"], host: "api.example.com" },
        },
      });
      expect(mockGetData).toHaveBeenCalledOnce();
      const opts = mockGetData.mock.calls[0]![0]!;
      expect(opts.filters).toEqual({
        level: ["error"],
        host: "api.example.com",
      });
    });

    it("deserializes timestamp filters to Date objects", async () => {
      mockGetData.mockClear();
      const handler = createHandler();
      const ts1 = 1700000000000;
      const ts2 = 1700100000000;
      await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {
          filters: { date: [ts1, ts2] },
        },
      });
      expect(mockGetData).toHaveBeenCalledOnce();
      const dates = mockGetData.mock.calls[0]![0]!.filters.date as Date[];
      expect(dates[0]).toBeInstanceOf(Date);
      expect(dates[0].getTime()).toBe(ts1);
      expect(dates[1]).toBeInstanceOf(Date);
      expect(dates[1].getTime()).toBe(ts2);
    });

    it("passes empty filters by default", async () => {
      mockGetData.mockClear();
      const handler = createHandler();
      await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {},
      });
      const opts = mockGetData.mock.calls[0]![0]!;
      expect(opts.filters).toEqual({});
    });

    it("returns error when getData throws", async () => {
      const failingGetData = vi.fn(async () => {
        throw new Error("Database connection failed");
      });
      const handler = createHandler({
        getData: failingGetData as unknown as typeof mockGetData,
      });
      const body = await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {},
      });
      expect(body.result.isError).toBe(true);
      expect(body.result.content[0].text).toContain(
        "Database connection failed",
      );
    });
  });

  describe("shared views", () => {
    const VIEW_URL = "https://app.example.com/logs";

    function viewHandler() {
      return createTableMCPHandler({
        schema: schema.definition,
        description: "Test table",
        getData: mockGetData,
        viewUrl: VIEW_URL,
      });
    }

    async function queryTable(
      handler: ReturnType<typeof viewHandler>,
      args: Record<string, unknown>,
    ) {
      const body = await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: args,
      });
      return body.result;
    }

    it("offers no view parameter or link without a viewUrl", async () => {
      const handler = createHandler();
      const list = await callHandler(handler, "tools/list");
      const tool = list.result.tools[0];
      expect(tool.inputSchema.properties.view).toBeUndefined();
      expect(tool.description).toBe("Test table");

      const result = await queryTable(handler, { filters: { host: "x" } });
      expect(JSON.parse(result.content[0].text).viewUrl).toBeUndefined();
    });

    it("describes the view parameter when a viewUrl is set", async () => {
      const list = await callHandler(viewHandler(), "tools/list");
      const tool = list.result.tools[0];
      expect(tool.inputSchema.properties.view.type).toBe("string");
      expect(tool.description).toContain("viewUrl");
    });

    it("returns a link to the exact view it queried", async () => {
      const result = await queryTable(viewHandler(), {
        filters: {
          level: ["error"],
          latency: [100, 500],
          date: [1700000000000, 1700003600000],
        },
      });
      const output = JSON.parse(result.content[0].text);
      expect(output.viewUrl).toBe(
        `${VIEW_URL}?level=error&latency=100-500&date=1700000000000-1700003600000`,
      );
      // Only echoed when the filters came from a link.
      expect(output.filters).toBeUndefined();
    });

    it("includes the link in metadata results too", async () => {
      const result = await queryTable(viewHandler(), {
        filters: { host: "x" },
        format: "metadata",
      });
      expect(JSON.parse(result.content[0].text).viewUrl).toBe(
        `${VIEW_URL}?host=x`,
      );
    });

    it("queries what a shared link shows and reports its filters", async () => {
      mockGetData.mockClear();
      const result = await queryTable(viewHandler(), {
        view: `${VIEW_URL}?level=error,warn&date=1700000000000-1700003600000`,
      });
      expect(mockGetData).toHaveBeenCalledWith({
        filters: {
          level: ["error", "warn"],
          date: [new Date(1700000000000), new Date(1700003600000)],
        },
      });
      const output = JSON.parse(result.content[0].text);
      expect(output.filters).toEqual({
        level: ["error", "warn"],
        date: [1700000000000, 1700003600000],
      });
      expect(output.viewUrl).toBe(
        `${VIEW_URL}?level=error%2Cwarn&date=1700000000000-1700003600000`,
      );
    });

    it("lets explicit filters override the link", async () => {
      mockGetData.mockClear();
      await queryTable(viewHandler(), {
        view: "?level=error&host=a",
        filters: { host: "b" },
      });
      expect(mockGetData).toHaveBeenCalledWith({
        filters: { level: ["error"], host: "b" },
      });
    });

    it("answers a link to another page with an error, without querying", async () => {
      mockGetData.mockClear();
      const result = await queryTable(viewHandler(), {
        view: "https://elsewhere.example.com/logs?host=x",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("not a view of this table");
      expect(mockGetData).not.toHaveBeenCalled();
    });

    it("leaves the link out when it would be too long to pass back", async () => {
      const result = await queryTable(viewHandler(), {
        filters: { host: "a".repeat(5000) },
      });
      const output = JSON.parse(result.content[0].text);
      expect(result.isError).toBeUndefined();
      expect(output.rows).toHaveLength(2);
      expect("viewUrl" in output).toBe(false);
    });

    it("rejects a relative viewUrl when the handler is created", () => {
      expect(() =>
        createTableMCPHandler({
          schema: schema.definition,
          description: "Test",
          getData: mockGetData,
          viewUrl: "/logs",
        }),
      ).toThrow(/absolute URL/);
    });
  });
});
