/**
 * A minimal MCP Apps host for trying the table view locally, the way Claude
 * or another host would run it: call `query_table`, read the tool's UI
 * resource, render it in a sandboxed iframe (scripts only: no same-origin, no
 * network), and answer the view's tool calls by forwarding them to the MCP
 * route.
 *
 *   pnpm --filter @dtf/mcp-app host
 *
 * then open http://localhost:5174. `/mcp` is proxied to MCP_URL (default: the
 * docs app's orders demo on port 3000).
 */
import {
  AppBridge,
  PostMessageTransport,
} from "@modelcontextprotocol/ext-apps/app-bridge";

type Json = Record<string, unknown>;

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const log = (text: string) => ($("log").textContent = text);

let nextId = 1;
async function rpc(endpoint: string, method: string, params: Json) {
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

async function run(event?: Event) {
  event?.preventDefault();
  log("");
  const endpoint = $<HTMLInputElement>("endpoint").value;
  const theme = $<HTMLSelectElement>("theme").value as "light" | "dark";
  const args = JSON.parse($<HTMLInputElement>("args").value) as Json;

  const { tools } = (await rpc(endpoint, "tools/list", {})) as {
    tools: Array<{ name: string; _meta?: { ui?: { resourceUri?: string } } }>;
  };
  const tool = tools.find((t) => t.name === "query_table");
  const uri = tool?._meta?.ui?.resourceUri;
  if (!uri) return log("query_table has no UI resource: is `app` set?");

  const [result, resource] = await Promise.all([
    rpc(endpoint, "tools/call", { name: "query_table", arguments: args }),
    rpc(endpoint, "resources/read", { uri }),
  ]);

  const iframe = document.createElement("iframe");
  iframe.sandbox.add("allow-scripts");
  iframe.style.height = "200px";
  $("frame").replaceChildren(iframe);

  const bridge = new AppBridge(
    null,
    { name: "test-host", version: "1.0.0" },
    { serverTools: {} },
    { hostContext: { theme, displayMode: "inline" } },
  );
  bridge.oncalltool = (params) => rpc(endpoint, "tools/call", params);
  bridge.onsizechange = ({ height }) => {
    if (height) iframe.style.height = `${height}px`;
  };
  bridge.oninitialized = () => {
    bridge.sendToolInput({ arguments: args });
    bridge.sendToolResult(result);
  };

  iframe.srcdoc = resource.contents[0].text;
  await new Promise((resolve) => iframe.addEventListener("load", resolve));
  await bridge.connect(
    new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!),
  );
}

$("form").addEventListener("submit", (event) => {
  run(event).catch((error: Error) => log(error.message));
});
