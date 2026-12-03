import { BASE_URL } from "@/lib/metadata/shared-metadata";
import manifest from "@dtf/registry-manifest";

export type RegistryItem = {
  name: string;
  title?: string;
  description?: string;
  registryDependencies?: string[];
  dependencies?: string[];
  files?: { path: string; type?: string }[];
};

export const registryItems: RegistryItem[] = manifest.items;

/**
 * The registry's name in the shadcn directory (ui.shadcn.com/docs/directory).
 * Because it is listed there, `npx shadcn@latest add @data-table-filters/<block>`
 * resolves in any project with no `registries` entry in components.json.
 */
export const REGISTRY_NAMESPACE = `@${manifest.name}`;

/** `@data-table-filters/data-table` — a block as the shadcn CLI addresses it. */
export function blockRef(name: string): string {
  return `${REGISTRY_NAMESPACE}/${name}`;
}

/**
 * The one line about libraries every install surface states, word for word.
 *
 * The blocks are written against Radix and install on either library. The
 * shadcn CLI rewrites `asChild` into `render` on its way into a Base UI
 * project; the handful of props it does not translate are spread from the
 * block's own `ui-compat.ts`, and the three components the two libraries
 * disagree about more deeply — accordion, sheet, sortable — ship with the
 * block instead of resolving from the project's `ui/`.
 *
 * `registry-install.yml` installs the Quick Start into a project of each kind
 * and typechecks it, and `docs-consistency.test.ts` checks that every
 * hand-written install surface carries this line too.
 */
export const RADIX_INIT_COMMAND = "npx shadcn@latest init -b radix -p lyra";
export const BASE_UI_INIT_COMMAND = "npx shadcn@latest init -d";

export const PREREQUISITE = `Works on either shadcn library: the CLI default, Base UI (\`${BASE_UI_INIT_COMMAND}\`), or Radix (\`${RADIX_INIT_COMMAND}\`). CI installs into both and typechecks them on every registry change and nightly.`;

/** The two blocks the Quick Start installs: the core table and the schema system. */
export const QUICK_START_BLOCKS = ["data-table", "data-table-schema"];

/**
 * The block that ships a working `/example` route — page, layout with the
 * providers, table schema, mock API — and pulls in every block it needs. It
 * is what a fresh project installs, so the first thing on screen is a table.
 */
export const EXAMPLE_BLOCK = "data-table-example-infinite";

/**
 * Starting from nothing: `shadcn init` creates the app, initializes shadcn,
 * and installs the blocks it is given, in one command. Verified on shadcn
 * 4.21.0: `--template next -p lyra` lands on Base UI (style `base-lyra`) and
 * `next build` is green; `-b radix -p lyra` lands on Radix. Not `-d`:
 * combined with `--name` it writes the pre-v4 `new-york` style instead of
 * `base-nova`.
 */
export const CREATE_PROJECT_DIR = "logs-viewer";
export const CREATE_PROJECT_COMMAND = `pnpm dlx shadcn@latest init ${blockRef(EXAMPLE_BLOCK)} --name ${CREATE_PROJECT_DIR} --template next -p lyra`;

/**
 * `pnpm dlx` is the one command here npm cannot run as written, so every
 * surface that hands it out names the requirement and the npm spelling.
 */
export const CREATE_PROJECT_NOTE =
  "Requires pnpm (`npm i -g pnpm`); `npx` and `npm run dev` work the same if you prefer npm.";

/**
 * The prompt to paste into an agent instead of running the command yourself.
 * It names the index the agent should read first and the one block to
 * install, and covers both starts: no app yet, or an existing project.
 */
export const AGENT_START_PROMPT = `Read ${BASE_URL}/llms.txt, then set up data-table-filters here: install ${blockRef(EXAMPLE_BLOCK)} with the shadcn CLI (run \`npx shadcn@latest init -d\` first if the project has no components.json; if there is no app yet, create one with \`${CREATE_PROJECT_COMMAND}\` instead), start the dev server, and open /example.`;

/**
 * The agent skill, installed with the `skills` CLI so it works in Claude
 * Code, Cursor or Codex alike. The home page's Skill tab, llms.txt and the
 * Quick Start all carry this exact line.
 */
export const SKILL_INSTALL_COMMAND =
  "npx skills add https://github.com/openstatushq/data-table-filters --skill data-table-filters";

/** The one line about creating a project that llms.txt and the MCP server state. */
export const CREATE_PROJECT = `Starting from nothing? \`${CREATE_PROJECT_COMMAND}\` creates a Next.js app, initializes shadcn on Base UI, and installs a working example route with every block it needs; run the dev server and open http://localhost:3000/example. Add \`-b radix\` before \`-p lyra\` for Radix.`;

/**
 * Agent-facing "when do I need this block?" guidance.
 *
 * `registry.json` descriptions say what a block *is*; an agent picking blocks
 * needs to know when it applies. Kept here (not in registry.json) because it is
 * documentation, not part of the shadcn manifest contract.
 *
 * Every registry item must have an entry — enforced by `build.test.ts` so a new
 * block can't ship undocumented.
 */
export const BLOCK_GUIDANCE: Record<string, string> = {
  "data-table":
    "Always install first. Core engine: table, the 4 filter types (input, checkbox, slider, timerange), infinite scroll, virtualization, and the in-memory store adapter.",
  "data-table-filter-command":
    "The table needs a cmd+k command palette for power-user filter input, with query history and keyboard shortcuts.",
  "data-table-cell":
    "Columns need formatted rendering: badges, bars, heatmaps, status codes, log levels, booleans, timestamps.",
  "data-table-sheet":
    "Clicking a row should open a detail side panel. Auto-installs the cell renderers.",
  "data-table-nuqs":
    "Filter state must live in the URL so links are shareable and bookmarkable. The default choice for Next.js apps.",
  "data-table-zustand":
    "Filter state must live in client app state instead of the URL, or the app already uses zustand.",
  "data-table-schema":
    "One declarative definition should drive columns, filters, sheet fields, and sorting. Required by the drizzle, mcp, and ai-filters blocks. Also carries the shared filter-semantics module that the SQL, in-memory, and TanStack engines all read from.",
  "data-table-drizzle":
    "Rows live in a SQL database and must be filtered server-side. This is the block for large tables: SQL-side filtering, faceted counts, cursor pagination, and sorting. If you installed this block before the filter-semantics fix, re-run `shadcn add` for both data-table-drizzle and data-table-schema: earlier copies compiled a numeric checkbox with exactly two values selected to `BETWEEN`, silently matching everything in between.",
  "data-table-tinybird":
    "Rows live in Tinybird (ClickHouse) — logs, events, traces — and must be filtered server-side. createTinybirdHandler answers exactly what the Drizzle handler answers (filters, facets, counts, cursor pagination, a typed scope) over one datasource through Tinybird's Query API, and timelineChart turns the scope into meta.chartData. No npm dependencies. Request values are inlined as hex, number and epoch literals, never as Tinybird template parameters.",
  "data-table-live":
    "New rows keep arriving (logs, events) and the table should follow them: a Live button that polls fetchPreviousPage for rows newer than the newest loaded, dims the rows from before the switch behind a marker row, and turns itself off when the user filters the time column or sorts. The endpoint must answer direction=prev with the rows after a cursor; the Drizzle and Tinybird handlers do.",
  "data-table-example-tinybird":
    "You want a log viewer running on Tinybird before wiring your own logs. Ships /example/logs (live mode, timeline chart, facets, row sheet) on the Tinybird handler, the logs datasource for tb deploy, and a seed script that can keep appending rows. Installs the infinite example alongside, whose schema it shares.",
  "data-table-example-postgres":
    "You want a log viewer running on Postgres before wiring your own table. Ships /example/postgres (live mode, timeline chart, facets, row sheet) on the Drizzle handler, the example_logs table definition, and a seed script that creates the table and can keep inserting rows. Needs DATABASE_URL. Installs the infinite example alongside, whose schema it shares.",
  "data-table-query":
    "The table fetches pages from an API endpoint — React Query infinite-query wiring with SuperJSON and facet merging.",
  "data-table-filter-command-ai":
    'Users should be able to filter in natural language ("errors in the last hour") on top of the command palette.',
  "data-table-mcp":
    "The table should be queryable by AI agents over MCP, using the same schema the UI uses. Set viewUrl to the page that shows the table and every result links to the same filtered view; the tool reads a link a person shares back into filters. Links only restore filters on a page that keeps them in the URL, so add data-table-nuqs too.",
  "data-table-mcp-app":
    "Agents answer with the table itself instead of a wall of JSON: in MCP Apps hosts such as Claude, a query_table result opens as the full table, filtered as the agent asked, and the person keeps filtering, sorting and scrolling right there. Pass app: tableApp to createTableMCPHandlerFromManifest; requires data-table-mcp.",
  "data-table-actions":
    "Users need to DO something to rows — replay, acknowledge, delete — not just read them. Actions are declared once next to their Drizzle handler; the list endpoint advertises them and stamps each row with what applies, the UI renders row menus, a bulk bar, and an apply-to-all-matching menu from that JSON, and one POST runs the handler in a transaction. Requires the drizzle block.",
  "data-table-chart":
    "The table should show a stacked timeline above the rows — one bar per time bucket, one series per level — with drag-to-zoom on the time filter. The endpoint has to return meta.chartData, which it computes itself: with Drizzle, one bucketed query in the route from the handler result's scope (range, bucketMs, where); for rows in memory, bucketChartData from lib/data-table/chart-data builds it with the same semantics. Pass the series (keys, labels, colours) or let the chart infer them from the data.",
  "data-table-example-infinite":
    "You want to see a complete table running before wiring your own data. Ships a /example route: a table schema, a mock API that filters, computes facets and cursor-paginates in memory with the same semantics as the Drizzle handler, and the infinite table with URL state, command palette and row sheet. Installs every block it needs. Delete app/example when you have your own table.",
  "data-table-remote":
    "The table should render from an API endpoint rather than from per-column code — you own the data and publish only a schema. Serve a table manifest (schema, primaryKey, capabilities, actions) with createTableManifestHandler, then point <DataTableRemote /> at it: columns, filters, sheet fields and row identity are all derived, and anything the endpoint says it cannot compute (facets, counts, chart, backwards paging) degrades instead of rendering empty.",
  "data-table-proxy":
    "The endpoint the table reads from is on another origin and needs a long-lived API key, which must never reach the browser (transport.headers runs there; it is for short-lived per-user tokens). createTableProxyHandler({ upstream, headers, authorize }) is a same-origin GET route that adds the key server-side: export its GET from app/api/orders/route.ts and re-export it from app/api/orders/schema/route.ts, then point <DataTableRemote /> at /api/orders/schema. The upstream URL is fixed by config, browser cookies and Authorization are not forwarded, upstream set-cookie is stripped. Pass authorize to require a signed-in user: without it anyone who can reach the route reads the upstream data with your key.",
};

export type Recipe = {
  /** Stable key — the `goal` an MCP client asks for. */
  id: string;
  title: string;
  when: string;
  blocks: string[];
  notes: string;
  /** Docs slugs to read after installing, in order. */
  docs: string[];
};

/**
 * Ordered install recipes. Agents do far better with "for this goal, install
 * exactly these, in this order" than with a catalog they have to reason over.
 */
export const RECIPES: Recipe[] = [
  {
    id: "example",
    docs: ["quick-start", "table-schema"],
    title: "Working example route (see it running first)",
    when: "A new or empty app, and the goal is a table on screen before any data is wired up.",
    // The example pulls the core block in itself; listing it first keeps the
    // recipe shaped like every other one, and the CLI installs it once.
    blocks: ["data-table", EXAMPLE_BLOCK],
    notes:
      "Installs app/example: a page and layout with the providers, a table schema, a mock API route, and the infinite table with a timeline chart, URL state, command palette and row sheet. Run the dev server and open /example. Change the columns in app/example/table-schema.ts; replace app/example/api/route.ts with createDrizzleHandler when the rows live in Postgres.",
  },
  {
    id: "large-table",
    docs: ["table-schema", "drizzle-orm", "data-fetching"],
    title: "Large table (server-side, 100k+ rows)",
    when: "Rows live in Postgres/MySQL/SQLite and cannot be shipped to the client.",
    blocks: [
      "data-table",
      "data-table-schema",
      "data-table-cell",
      "data-table-sheet",
      "data-table-drizzle",
      "data-table-query",
      "data-table-nuqs",
    ],
    notes:
      "Define the table once with createTableSchema, pass it to createDrizzleHandler in a route handler, and to createDataTableQueryOptions on the client. Filtering, faceted counts, sorting, and cursor pagination all run in SQL; the client only ever holds the pages it rendered.",
  },
  {
    id: "log-viewer",
    docs: ["examples", "tinybird", "table-schema"],
    title: "Log viewer on Tinybird (live mode, timeline chart)",
    when: "Logs or events live in Tinybird or ClickHouse, and the table should follow new rows as they arrive.",
    blocks: ["data-table", "data-table-example-tinybird"],
    notes:
      "Installs app/example/logs on top of the infinite example, the Tinybird handler, live mode, and tinybird/datasources/logs.datasource. Run tb local start, then tb deploy from the tinybird folder (cd tinybird && tb deploy), load rows with npx tsx app/example/logs/seed.ts --follow, then open /example/logs. Point columnMapping in app/example/logs/api/route.ts at your own datasource when the logs are yours.",
  },
  {
    id: "log-viewer-postgres",
    docs: ["examples", "drizzle-orm", "table-schema"],
    title: "Log viewer on Postgres (live mode, timeline chart)",
    when: "Logs or events live in Postgres, and the table should follow new rows as they arrive.",
    blocks: ["data-table", "data-table-example-postgres"],
    notes:
      "Installs app/example/postgres on top of the infinite example, the Drizzle handler, live mode, and the example_logs table definition. Set DATABASE_URL, create the table and load rows with npx tsx app/example/postgres/seed.ts --follow, then open /example/postgres. Point logs-table.ts and columnMapping at your own table when the logs are yours.",
  },
  {
    id: "client-side-table",
    docs: ["quick-start", "state-management", "ui-components"],
    title: "Client-side table (data already in memory)",
    when: "A few thousand rows at most, already fetched or imported.",
    blocks: ["data-table", "data-table-cell", "data-table-sheet"],
    notes:
      "Use the memory adapter via useMemoryAdapter. No API route and no schema block required.",
  },
  {
    id: "unknown-data-shape",
    docs: ["quick-start", "builder"],
    title: "Zero-config table from raw JSON",
    when: "The shape of the data is not known ahead of time.",
    blocks: ["data-table", "data-table-schema"],
    notes:
      "Render <DataTableAuto data={json} />, or call inferSchemaFromJSON + createTableSchema.fromJSON to get columns, filters, and sheet fields inferred from the data itself.",
  },
  {
    id: "headless-table",
    docs: ["headless", "table-schema", "data-fetching"],
    title: "Table pointed at an API endpoint",
    when: "The data and its endpoint are owned elsewhere, and the app should render whatever the endpoint describes without per-column code.",
    blocks: [
      "data-table",
      "data-table-schema",
      "data-table-query",
      "data-table-nuqs",
      "data-table-remote",
    ],
    notes:
      'Serve a manifest with createTableManifest + createTableManifestHandler on the endpoint that owns the data, then render <DataTableRemote manifestEndpoint="/api/logs/schema" />. Pass initialManifest (a build-time snapshot or a server prefetch) to avoid a round trip before the first paint. Use the transport option for another origin, short-lived per-user auth tokens, or a plain-JSON API. If the upstream needs a long-lived API key, install the proxy separately (npx shadcn@latest add @data-table-filters/data-table-proxy) and mount createTableProxyHandler as a same-origin route (app/api/orders/route.ts plus app/api/orders/schema/route.ts re-exporting its GET) so the key stays on the server, with an authorize hook to require a signed-in user.',
  },
  {
    id: "actionable-table",
    docs: ["table-schema", "drizzle-orm", "actions"],
    title: "Table with row actions (server-side)",
    when: "Rows live in Postgres and users need to act on them — replay, acknowledge, discard — from the table.",
    blocks: [
      "data-table",
      "data-table-schema",
      "data-table-drizzle",
      "data-table-query",
      "data-table-nuqs",
      "data-table-actions",
    ],
    notes:
      "Declare actions with createActionHandler next to createDrizzleHandler, sharing its filters and columnMapping. The list route adds meta.actions and per-row _actions; a POST route calls actionHandler.execute. On the client, wrap the table in DataTableActionsProvider and drop in createActionsColumn and DataTableActionsBar.",
  },
  {
    id: "ai-queryable-table",
    docs: ["table-schema", "ai-filters", "mcp"],
    title: "AI-queryable table",
    when: "Agents or end users should query the table in natural language.",
    blocks: [
      "data-table",
      "data-table-schema",
      "data-table-filter-command",
      "data-table-filter-command-ai",
      "data-table-mcp",
    ],
    notes:
      "The schema drives all three surfaces: UI filters, the AI filter parser, and the MCP tool definition. Define columns once. For shared view links (the MCP viewUrl option), the page also needs data-table-nuqs.",
  },
];
