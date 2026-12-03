import type { TableMCPApp } from "@dtf/registry/lib/mcp";
import { TABLE_VIEW_HTML } from "./table-view-html";

/**
 * The table drawn inside the chat, for MCP Apps hosts. Pass it as `app` to
 * `createTableMCPHandlerFromManifest`:
 *
 * ```ts
 * export const POST = createTableMCPHandlerFromManifest({
 *   manifestUrl: "https://api.example.com/orders/schema",
 *   app: tableApp,
 * });
 * ```
 *
 * The view is one self-contained HTML document (about 1 MB, 300 KB
 * gzipped), served to the host as an MCP resource. It has no network access:
 * every page it loads is a tool call to this route.
 */
export const tableApp: TableMCPApp = { html: TABLE_VIEW_HTML };

export { TABLE_VIEW_HTML };
