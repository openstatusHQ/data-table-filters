import type { CounterStore } from "@/lib/registry/installs";
import { dayKey } from "@/lib/registry/installs";

/**
 * Usage counting for the docs MCP server at `/api/mcp`.
 *
 * The same idea as the registry install counters: the handler serves the
 * request unchanged, and the route records what was asked after the response
 * is sent. Only the tool name is stored — never the arguments, so a search
 * query never reaches Upstash.
 *
 * Keys, all in Upstash:
 *
 *   mcp:docs:tool:<tool>:<day>   calls of one tool on one UTC day
 *   mcp:docs:tool:<tool>         calls of one tool, all time
 */

export const DOCS_MCP_TOOLS = [
  "search_docs",
  "get_doc",
  "list_blocks",
  "get_install_plan",
] as const;

export type DocsMcpTool = (typeof DOCS_MCP_TOOLS)[number];

const KNOWN = new Set<string>(DOCS_MCP_TOOLS);

export const MCP_KEYS = {
  tool: (tool: DocsMcpTool, day: string) => `mcp:docs:tool:${tool}:${day}`,
  toolTotal: (tool: DocsMcpTool) => `mcp:docs:tool:${tool}`,
};

/**
 * The tool names called in one JSON-RPC body — a single message or a batch.
 * Only well-formed `tools/call` requests for one of our tools count: a
 * `jsonrpc: "2.0"` message with an `id` (without one it is a notification,
 * which the server never answers). Anything else is ignored, so a client
 * sending a made-up name or a malformed message cannot create or inflate keys.
 */
export function toolCallsFromBody(body: unknown): DocsMcpTool[] {
  const messages = Array.isArray(body) ? body : [body];
  const tools: DocsMcpTool[] = [];

  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const { jsonrpc, id, method, params } = message as {
      jsonrpc?: unknown;
      id?: unknown;
      method?: unknown;
      params?: { name?: unknown };
    };
    if (jsonrpc !== "2.0") continue;
    if (typeof id !== "string" && typeof id !== "number") continue;
    if (method !== "tools/call") continue;
    const name = params?.name;
    if (typeof name === "string" && KNOWN.has(name)) {
      tools.push(name as DocsMcpTool);
    }
  }

  return tools;
}

/** `toolCallsFromBody` for a raw request body; invalid JSON counts nothing. */
export function toolCallsFromText(text: string): DocsMcpTool[] {
  try {
    return toolCallsFromBody(JSON.parse(text));
  } catch {
    return [];
  }
}

export async function recordToolCalls(
  store: CounterStore,
  input: { tools: DocsMcpTool[]; at: Date },
): Promise<void> {
  if (input.tools.length === 0) return;

  const day = dayKey(input.at);
  const pipeline = store.pipeline();
  for (const tool of input.tools) {
    pipeline.incr(MCP_KEYS.tool(tool, day));
    pipeline.incr(MCP_KEYS.toolTotal(tool));
  }
  await pipeline.exec();
}
