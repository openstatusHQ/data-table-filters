import { DataTableFilterCommand } from "@dtf/registry/components/data-table/data-table-filter-command";
import { DataTableRefreshButton } from "@dtf/registry/components/data-table/data-table-refresh-button";
import { DataTableRemote } from "@dtf/registry/components/data-table/data-table-remote";
import {
  opaqueCursorPagination,
  timestampCursorPagination,
} from "@dtf/registry/lib/data-table";
import type { TableManifest } from "@dtf/registry/lib/table-schema";
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
  type McpUiHostContext,
} from "@modelcontextprotocol/ext-apps";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NuqsTestingAdapter } from "nuqs/adapters/testing";
import * as React from "react";
import { createRoot } from "react-dom/client";
import {
  createBridgeFetch,
  loadManifest,
  readQueryResult,
  type CallTool,
} from "./bridge";
import { RowSheet } from "./sheet";
import "./styles.css";

/**
 * The table, drawn in an MCP Apps host after a `query_table` call.
 *
 * It starts from the filters the agent queried and from there is an ordinary
 * table: the person can change filters, sort, scroll for more and open a row.
 * Filter state lives in memory, since a sandboxed iframe has no address bar
 * worth writing to.
 */

type State =
  | { phase: "waiting" }
  | { phase: "ready"; manifest: TableManifest; search: string }
  | { phase: "failed"; message: string };

const app = new App({ name: "data-table", version: "1.0.0" });

const callTool: CallTool = async (name, args) =>
  app.callServerTool({ name, arguments: args });

const transport = { baseUrl: "", fetch: createBridgeFetch(callTool) };

function applyHostContext(context: McpUiHostContext | undefined) {
  if (!context) return;
  if (context.theme) {
    applyDocumentTheme(context.theme);
    document.documentElement.classList.toggle("dark", context.theme === "dark");
  }
  if (context.styles?.variables) {
    applyHostStyleVariables(context.styles.variables);
  }
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground flex h-32 items-center justify-center p-4 text-sm">
      {children}
    </div>
  );
}

/**
 * URL state without a URL: the query string lives in React state, and every
 * update the table makes is written back to it.
 */
function MemoryUrlState({
  initial,
  children,
}: {
  initial: string;
  children: React.ReactNode;
}) {
  const [search, setSearch] = React.useState(initial);
  return (
    <NuqsTestingAdapter
      searchParams={search}
      onUrlUpdate={(event) => setSearch(event.queryString)}
    >
      {children}
    </NuqsTestingAdapter>
  );
}

function View() {
  const [state, setState] = React.useState<State>({ phase: "waiting" });
  const [queryClient] = React.useState(() => new QueryClient());

  React.useEffect(() => {
    let manifest: Promise<TableManifest> | undefined;
    app.ontoolresult = (result) => {
      const read = readQueryResult(result);
      if ("error" in read) {
        setState({ phase: "failed", message: read.error });
        return;
      }
      manifest ??= loadManifest(callTool);
      manifest.then(
        (loaded) =>
          setState({ phase: "ready", manifest: loaded, search: read.search }),
        (error: unknown) =>
          setState({
            phase: "failed",
            message:
              error instanceof Error
                ? error.message
                : "The table failed to load.",
          }),
      );
    };
    app.onhostcontextchanged = applyHostContext;
    app.connect().then(
      () => applyHostContext(app.getHostContext()),
      () =>
        setState({
          phase: "failed",
          message: "This view only works inside an MCP Apps host.",
        }),
    );
  }, []);

  if (state.phase === "waiting") return <Message>Loading the table…</Message>;
  if (state.phase === "failed") return <Message>{state.message}</Message>;

  return (
    <MemoryUrlState initial={state.search}>
      <QueryClientProvider client={queryClient}>
        <div className="h-[560px]">
          <DataTableRemote
            manifestEndpoint="/table/schema"
            dataEndpoint="/table"
            initialManifest={state.manifest}
            manifestOptions={{ enabled: false }}
            transport={transport}
            // The default cursor is a timestamp. An endpoint that only pages
            // forward may use any cursor (an offset, a token), which the
            // opaque strategy sends back untouched. Same rule as /headless.
            pagination={
              state.manifest.capabilities.backwardPagination
                ? timestampCursorPagination()
                : opaqueCursorPagination()
            }
            tableId="mcp"
            commandSlot={({ filterSchema, tableId }) => (
              <DataTableFilterCommand schema={filterSchema} tableId={tableId} />
            )}
            toolbarActions={({ refresh }) => [
              <DataTableRefreshButton key="refresh" onClick={refresh} />,
            ]}
            sheetSlot={(fields) => (
              <RowSheet fields={fields} manifest={state.manifest} />
            )}
          />
        </div>
      </QueryClientProvider>
    </MemoryUrlState>
  );
}

createRoot(document.getElementById("root")!).render(<View />);
