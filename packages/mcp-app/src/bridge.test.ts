import { describe, expect, it, vi } from "vitest";
import {
  createBridgeFetch,
  loadManifest,
  readQueryResult,
  ToolCallError,
  type CallTool,
  type ToolResult,
} from "./bridge";

function tool(result: ToolResult) {
  return vi.fn<CallTool>(async () => result);
}

describe("createBridgeFetch", () => {
  it("sends only the query string, whatever URL the table built", async () => {
    const callTool = tool({ structuredContent: { status: 200, body: "{}" } });
    const bridged = createBridgeFetch(callTool);
    await bridged("/table?level=error&cursor=10");
    await bridged(new URL("https://elsewhere.example/steal?size=5"));
    await bridged(new Request("https://x.example/table"));
    expect(callTool.mock.calls).toEqual([
      ["table_page", { search: "?level=error&cursor=10" }],
      ["table_page", { search: "?size=5" }],
      ["table_page", { search: "" }],
    ]);
  });

  it("answers with the upstream status and body", async () => {
    const bridged = createBridgeFetch(
      tool({ structuredContent: { status: 200, body: '{"data":[]}' } }),
    );
    const response = await bridged("/table");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ data: [] });
  });

  it("keeps a failed status, so the table shows its own error", async () => {
    const bridged = createBridgeFetch(
      tool({ structuredContent: { status: 401 } }),
    );
    const response = await bridged("/table");
    expect(response.status).toBe(401);
    expect(await response.text()).toBe("");
  });

  it("treats a malformed answer as a bad gateway", async () => {
    const bridged = createBridgeFetch(tool({ structuredContent: "nope" }));
    expect((await bridged("/table")).status).toBe(502);
  });

  it("throws the server's message when the tool call failed", async () => {
    const bridged = createBridgeFetch(
      tool({
        isError: true,
        content: [{ type: "text", text: "Could not reach the upstream." }],
      }),
    );
    await expect(bridged("/table")).rejects.toThrow(
      new ToolCallError("Could not reach the upstream."),
    );
  });
});

describe("loadManifest", () => {
  it("returns the manifest the server sent", async () => {
    const manifest = { version: "0.0.1", schema: { columns: [] } };
    const callTool = tool({ structuredContent: { manifest } });
    await expect(loadManifest(callTool)).resolves.toEqual(manifest);
    expect(callTool).toHaveBeenCalledWith("table_manifest", {});
  });

  it("fails without one", async () => {
    await expect(loadManifest(tool({ structuredContent: {} }))).rejects.toThrow(
      "The server sent no table manifest.",
    );
  });

  it("passes on the server's error", async () => {
    await expect(
      loadManifest(
        tool({ isError: true, content: [{ type: "text", text: "Denied." }] }),
      ),
    ).rejects.toThrow("Denied.");
  });
});

describe("readQueryResult", () => {
  it("starts from the query string of the agent's call", () => {
    expect(
      readQueryResult({ structuredContent: { viewSearch: "?level=error" } }),
    ).toEqual({ search: "?level=error" });
  });

  it("starts unfiltered when the result has no query string", () => {
    expect(
      readQueryResult({ content: [{ type: "text", text: "{}" }] }),
    ).toEqual({ search: "" });
  });

  it("shows the error of a failed call", () => {
    expect(
      readQueryResult({
        isError: true,
        content: [
          { type: "text", text: "The link is not a view of this table." },
        ],
      }),
    ).toEqual({ error: "The link is not a view of this table." });
  });

  it("has a fallback message for an error without text", () => {
    expect(readQueryResult({ isError: true })).toEqual({
      error: "The request failed.",
    });
  });
});
