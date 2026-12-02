import { createDocsMcpHandler } from "@/lib/llms/docs-mcp";
import { recordToolCalls, toolCallsFromText } from "@/lib/llms/docs-mcp-usage";
import { getAllSections, getSection } from "@/lib/mdx";
import { Redis } from "@upstash/redis";
import { after } from "next/server";

/**
 * The documentation as an MCP server, at `/api/mcp`.
 *
 * Add it once and an agent can ask the docs a question — `search_docs`,
 * `get_doc`, `list_blocks`, `get_install_plan` — instead of fetching pages by
 * URL and reading around the answer.
 */
const docsHandler = createDocsMcpHandler(async () => {
  const sections = await getAllSections("docs");

  const docs = await Promise.all(
    sections.map(async (meta) => {
      const section = await getSection("docs", meta.slug);
      return section ? { meta, source: section.source } : null;
    }),
  );

  return docs.filter((doc) => doc !== null);
});

/**
 * Serves the request unchanged, then counts its tool calls after the response
 * is sent (see `docs-mcp-usage.ts`). Without Upstash credentials (local dev,
 * CI) it is a pass-through.
 *
 * The body is read once and the tool names are taken from it before the
 * handler runs, so only the names — not a second copy of the body — are held
 * until `after()` fires.
 */
async function handler(request: Request): Promise<Response> {
  if (
    request.method !== "POST" ||
    !process.env.UPSTASH_REDIS_REST_URL ||
    !process.env.UPSTASH_REDIS_REST_TOKEN
  ) {
    return docsHandler(request);
  }

  const at = new Date();
  const body = await request.text();
  const tools = toolCallsFromText(body);

  if (tools.length > 0) {
    after(() =>
      recordToolCalls(Redis.fromEnv(), { tools, at }).catch(
        (error: unknown) => {
          console.error("[docs-mcp-usage] failed to record", error);
        },
      ),
    );
  }

  return docsHandler(
    new Request(request.url, {
      method: request.method,
      headers: request.headers,
      body,
      signal: request.signal,
    }),
  );
}

export { handler as DELETE, handler as GET, handler as POST };
