import {
  createSchema,
  field,
  type SchemaDefinition,
} from "@dtf/registry/lib/store/schema";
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

function createHandler(overrides?: {
  getData?: (opts: any) => Promise<any>;
  schema?: SchemaDefinition;
  sortable?: readonly string[];
}) {
  return createTableMCPHandler({
    schema: overrides?.schema ?? schema.definition,
    description: "Test table",
    getData: overrides?.getData ?? mockGetData,
    sortable: overrides?.sortable,
  });
}

async function queryTable(
  handler: ReturnType<typeof createHandler>,
  args: Record<string, unknown>,
) {
  const body = await callHandler(handler, "tools/call", {
    name: "query_table",
    arguments: args,
  });
  return body;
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

    it("hands getData a bare sort and a bare comparison number as lists of one", async () => {
      const getData = vi.fn(async (_opts: any) => ({ rows: [], total: 0 }));
      const handler = createTableMCPHandler({
        schema: {
          latency: field.withOperators(
            field.array(field.number()).delimiter("-"),
            ["gte"],
          ),
          sort: field.multiSort(),
        },
        description: "Test table",
        getData,
      });
      const body = await callHandler(handler, "tools/call", {
        name: "query_table",
        arguments: {
          filters: {
            latency: { operator: "gte", value: 500 },
            sort: { id: "latency", desc: true },
          },
        },
      });
      expect(body.result.isError).toBeUndefined();
      expect(getData.mock.calls[0]![0]!.filters).toEqual({
        latency: { operator: "gte", value: [500] },
        sort: [{ id: "latency", desc: true }],
      });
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

  describe("sortable columns", () => {
    const sortSchema = { ...schema.definition, sort: field.sort() };

    it("takes any sort id when no sortable list is given", async () => {
      const getData = vi.fn(async () => ({ rows: [], total: 0 }));
      const handler = createHandler({ schema: sortSchema, getData });
      const body = await queryTable(handler, {
        filters: { sort: { id: "anything", desc: true } },
      });
      expect(body.result.isError).toBeUndefined();
      expect(getData).toHaveBeenCalled();
    });

    it("lists the sortable columns in the tool schema", async () => {
      const handler = createHandler({
        schema: sortSchema,
        sortable: ["latency", "date"],
      });
      const body = await callHandler(handler, "tools/list");
      const sort =
        body.result.tools[0].inputSchema.properties.filters.properties.sort;
      expect(sort.properties.id.enum).toEqual(["latency", "date"]);
    });

    // Regression: a misspelt sort column used to reach getData, which
    // ignored it, and the rows came back in the default order with a link
    // that claimed the sort.
    it("refuses a sort on any other column, naming the ones it takes", async () => {
      const getData = vi.fn(async () => ({ rows: [], total: 0 }));
      const handler = createHandler({
        schema: sortSchema,
        getData,
        sortable: ["latency", "date"],
      });
      const body = await queryTable(handler, {
        filters: { sort: { id: "nonexistent", desc: true } },
      });
      expect(JSON.stringify(body)).toContain("Sortable columns: latency, date");
      expect(getData).not.toHaveBeenCalled();
    });

    it("limits every entry of a multi-column sort", async () => {
      const getData = vi.fn(async () => ({ rows: [], total: 0 }));
      const handler = createHandler({
        schema: { ...schema.definition, sort: field.multiSort() },
        getData,
        sortable: ["latency", "date"],
      });
      const ok = await queryTable(handler, {
        filters: {
          sort: [
            { id: "latency", desc: true },
            { id: "date", desc: false },
          ],
        },
      });
      expect(ok.result.isError).toBeUndefined();
      getData.mockClear();
      const refused = await queryTable(handler, {
        filters: {
          sort: [
            { id: "latency", desc: true },
            { id: "nope", desc: false },
          ],
        },
      });
      expect(JSON.stringify(refused)).toContain(
        "Sortable columns: latency, date",
      );
      expect(getData).not.toHaveBeenCalled();
    });
  });

  describe("result size", () => {
    const wide = {
      rows: Array.from({ length: 30 }, (_, index) => ({
        value: `id-${index}`,
        total: index === 7 ? 9 : 1,
      })),
      total: 38,
    };
    const getData = async () => ({
      rows: mockRows,
      total: 2,
      facets: { id: wide },
    });

    // Regression: a facet on an id-like column returned one entry per row.
    it("returns the most frequent facet values, not every one", async () => {
      const body = await queryTable(createHandler({ getData }), {
        format: "metadata",
      });
      const { facets } = JSON.parse(body.result.content[0].text);
      expect(facets.id.rows).toHaveLength(20);
      expect(facets.id.rows[0]).toEqual({ value: "id-7", total: 9 });
      expect(facets.id.distinct).toBe(30);
      expect(facets.id.truncated).toBe(true);
      expect(facets.id.total).toBe(38);
    });

    it("takes the number of facet values from the call", async () => {
      const handler = createHandler({ getData });
      const few = await queryTable(handler, {
        format: "metadata",
        facetLimit: 3,
      });
      expect(
        JSON.parse(few.result.content[0].text).facets.id.rows,
      ).toHaveLength(3);
      const all = await queryTable(handler, {
        format: "metadata",
        facetLimit: 100,
      });
      const facet = JSON.parse(all.result.content[0].text).facets.id;
      expect(facet.rows).toHaveLength(30);
      expect(facet.truncated).toBeUndefined();
    });

    it("returns only the columns a call names", async () => {
      const body = await queryTable(createHandler(), {
        columns: ["id", "latency"],
      });
      expect(JSON.parse(body.result.content[0].text).rows).toEqual([
        { id: 1, latency: 200 },
        { id: 2, latency: 50 },
      ]);
    });

    // Regression: a column that is real but empty on this page (an optional
    // `message`) must not be refused as unknown. The rows come back, with a
    // note the agent can act on if the name was a typo.
    it("reports a column no returned row has instead of failing", async () => {
      const body = await queryTable(createHandler(), {
        columns: ["id", "message"],
      });
      expect(body.result.isError).toBeUndefined();
      expect(JSON.parse(body.result.content[0].text)).toMatchObject({
        rows: [{ id: 1 }, { id: 2 }],
        missingColumns: ["message"],
        availableColumns: ["id", "level", "host", "latency"],
      });
    });

    it("adds no note when every named column is there", async () => {
      const body = await queryTable(createHandler(), { columns: ["id"] });
      expect(JSON.parse(body.result.content[0].text)).not.toHaveProperty(
        "missingColumns",
      );
    });
  });

  describe("paging", () => {
    it("has no nextCursor when the data source gives none", async () => {
      const body = await queryTable(createHandler(), {});
      expect(JSON.parse(body.result.content[0].text)).not.toHaveProperty(
        "nextCursor",
      );
    });

    it("passes the data source's nextCursor through", async () => {
      const handler = createHandler({
        getData: async () => ({ rows: mockRows, total: 9, nextCursor: 1700 }),
      });
      const body = await queryTable(handler, {});
      expect(JSON.parse(body.result.content[0].text).nextCursor).toBe(1700);
    });

    it("says null on the last page", async () => {
      const handler = createHandler({
        getData: async () => ({ rows: mockRows, total: 2, nextCursor: null }),
      });
      const body = await queryTable(handler, {});
      expect(JSON.parse(body.result.content[0].text).nextCursor).toBeNull();
    });
  });

  describe("invalid values", () => {
    it("names the values a column takes", async () => {
      const body = await queryTable(createHandler(), {
        filters: { level: ["fatal"] },
      });
      expect(JSON.stringify(body)).toContain(
        "Allowed values: error, warn, info",
      );
    });
  });
});
