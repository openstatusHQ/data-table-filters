import { describe, expect, it } from "vitest";
import { readRpcResponse } from "./rpc";

function sse(body: string) {
  return new Response(body, {
    headers: { "content-type": "text/event-stream" },
  });
}

describe("readRpcResponse", () => {
  it("reads a plain JSON answer", async () => {
    const response = Response.json({ jsonrpc: "2.0", id: 1, result: { a: 1 } });
    await expect(readRpcResponse(response, 1)).resolves.toMatchObject({
      result: { a: 1 },
    });
  });

  it("reads the answer to its id from an event stream", async () => {
    const response = sse(
      [
        "event: message",
        'data: {"jsonrpc":"2.0","method":"notifications/progress"}',
        "",
        "event: message",
        'data: {"jsonrpc":"2.0","id":2,"result":{"ok":true}}',
        "",
      ].join("\r\n"),
    );
    await expect(readRpcResponse(response, 2)).resolves.toMatchObject({
      result: { ok: true },
    });
  });

  it("passes on an error answer", async () => {
    const response = sse(
      'data: {"jsonrpc":"2.0","id":3,"error":{"message":"Nope."}}\n\n',
    );
    await expect(readRpcResponse(response, 3)).resolves.toMatchObject({
      error: { message: "Nope." },
    });
  });

  it("fails when the stream holds no answer", async () => {
    await expect(readRpcResponse(sse("event: ping\n\n"), 4)).rejects.toThrow(
      "The server's event stream held no answer.",
    );
  });
});
