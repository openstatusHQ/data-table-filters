/**
 * A minimal MCP Apps host for trying the table view locally, the way Claude
 * or another host would run it: call `query_table`, read the tool's UI
 * resource, render it in a sandboxed iframe (scripts only, no same-origin)
 * under a policy that blocks every network request, and answer the view's
 * tool calls by forwarding them to the MCP route.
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
import { readRpcResponse } from "./rpc";

type Json = Record<string, unknown>;

const $ = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
const log = (text: string) => ($("log").textContent = text);

/**
 * What a host puts around the view: no request leaves the iframe, so the
 * view can only reach its data through the bridge.
 */
const VIEW_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:";

function withPolicy(html: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${VIEW_POLICY}">`;
  return html.includes("<head>")
    ? html.replace("<head>", `<head>${meta}`)
    : `${meta}${html}`;
}

let nextId = 1;
// `any`: a JSON-RPC result is whatever the method returns, and this harness
// hands each one straight to the bridge, whose types say what it expects.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function rpc(
  endpoint: string,
  method: string,
  params: Json,
): Promise<any> {
  const id = nextId++;
  const response = await fetch(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const body = await readRpcResponse(response, id);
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
  iframe.title = "Table view";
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

  // Listening before the view loads, so its first message is not missed.
  // The iframe's window stays the same object when `srcdoc` navigates it.
  await bridge.connect(
    new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!),
  );
  iframe.srcdoc = withPolicy(resource.contents[0].text);
}

$("form").addEventListener("submit", (event) => {
  run(event).catch((error: Error) => log(error.message));
});
