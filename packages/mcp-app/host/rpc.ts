/**
 * The JSON-RPC answer in a Streamable HTTP response: plain JSON, or the
 * `data:` line of a server-sent event carrying the answer to `id`.
 */
export async function readRpcResponse(
  response: Response,
  id: number,
): Promise<{ result?: unknown; error?: { message: string } }> {
  if (!response.headers.get("content-type")?.includes("text/event-stream")) {
    return response.json();
  }
  const text = await response.text();
  for (const line of text.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    const message = JSON.parse(line.slice(5));
    if (message.id === id) return message;
  }
  throw new Error("The server's event stream held no answer.");
}
