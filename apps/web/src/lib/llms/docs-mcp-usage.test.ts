import type { CounterPipeline } from "@/lib/registry/installs";
import { describe, expect, it } from "vitest";
import { createDocsMcpServer } from "./docs-mcp";
import {
  DOCS_MCP_TOOLS,
  MCP_KEYS,
  recordToolCalls,
  toolCallsFromBody,
  toolCallsFromText,
} from "./docs-mcp-usage";

const call = (name: unknown, id = 1) => ({
  jsonrpc: "2.0",
  id,
  method: "tools/call",
  params: { name, arguments: { query: "faceted counts" } },
});

describe("toolCallsFromBody", () => {
  it("names the tool in a single call", () => {
    expect(toolCallsFromBody(call("search_docs"))).toEqual(["search_docs"]);
  });

  it("names every tool in a batch", () => {
    expect(
      toolCallsFromBody([call("search_docs", 1), call("get_doc", 2)]),
    ).toEqual(["search_docs", "get_doc"]);
  });

  it("ignores messages that are not tool calls", () => {
    expect(
      toolCallsFromBody([
        { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
      ]),
    ).toEqual([]);
  });

  it("ignores unknown tool names, so clients cannot create keys", () => {
    expect(toolCallsFromBody(call("drop_tables"))).toEqual([]);
    expect(toolCallsFromBody(call(42))).toEqual([]);
  });

  it("ignores bodies that are not JSON-RPC", () => {
    expect(toolCallsFromBody(null)).toEqual([]);
    expect(toolCallsFromBody("tools/call")).toEqual([]);
    expect(toolCallsFromBody({ method: "tools/call" })).toEqual([]);
  });

  it("ignores malformed tool calls for a known tool", () => {
    const { jsonrpc: _jsonrpc, ...noVersion } = call("search_docs");
    const { id: _id, ...noId } = call("search_docs");
    expect(toolCallsFromBody(noVersion)).toEqual([]);
    expect(
      toolCallsFromBody({ ...call("search_docs"), jsonrpc: "1.0" }),
    ).toEqual([]);
    expect(toolCallsFromBody(noId)).toEqual([]);
    expect(toolCallsFromBody({ ...call("search_docs"), id: null })).toEqual([]);
  });
});

describe("toolCallsFromText", () => {
  it("parses a raw body", () => {
    expect(toolCallsFromText(JSON.stringify(call("get_doc")))).toEqual([
      "get_doc",
    ]);
  });

  it("counts nothing for invalid JSON", () => {
    expect(toolCallsFromText("{not json")).toEqual([]);
    expect(toolCallsFromText("")).toEqual([]);
  });
});

function fakeStore() {
  const ops: [string, string][] = [];
  let execs = 0;
  const pipeline: CounterPipeline = {
    incr: (key) => ops.push(["incr", key]),
    pfadd: (key) => ops.push(["pfadd", key]),
    exec: async () => {
      execs += 1;
      return [];
    },
  };
  return { store: { pipeline: () => pipeline }, ops, execs: () => execs };
}

describe("recordToolCalls", () => {
  const at = new Date("2026-12-02T10:15:00Z");

  it("counts each call per day and all time, in one round trip", async () => {
    const { store, ops, execs } = fakeStore();
    await recordToolCalls(store, { tools: ["search_docs", "get_doc"], at });

    expect(ops).toEqual([
      ["incr", "mcp:docs:tool:search_docs:2026-12-02"],
      ["incr", "mcp:docs:tool:search_docs"],
      ["incr", "mcp:docs:tool:get_doc:2026-12-02"],
      ["incr", "mcp:docs:tool:get_doc"],
    ]);
    expect(execs()).toBe(1);
  });

  it("does nothing when there were no tool calls", async () => {
    const { store, ops, execs } = fakeStore();
    await recordToolCalls(store, { tools: [], at });
    expect(ops).toEqual([]);
    expect(execs()).toBe(0);
  });

  it("keys match the documented layout", () => {
    expect(MCP_KEYS.tool("list_blocks", "2026-12-02")).toBe(
      "mcp:docs:tool:list_blocks:2026-12-02",
    );
    expect(MCP_KEYS.toolTotal("list_blocks")).toBe("mcp:docs:tool:list_blocks");
  });
});

describe("DOCS_MCP_TOOLS", () => {
  it("matches the tools the docs server registers", () => {
    const server = createDocsMcpServer(async () => ({
      docs: [],
      sections: [],
    }));
    const registered = Object.keys(
      (server as unknown as { _registeredTools: Record<string, unknown> })
        ._registeredTools,
    );
    expect([...registered].sort()).toEqual([...DOCS_MCP_TOOLS].sort());
  });
});
