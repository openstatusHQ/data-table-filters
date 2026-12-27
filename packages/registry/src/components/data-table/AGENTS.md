# data-table-filters

Notes for coding agents working on the table in this directory.

These files were installed from the data-table-filters shadcn registry
(<https://data-table.openstatus.dev>). They are source this project owns, not a
dependency: edit them freely. To add or update a block, run
`npx shadcn@latest add @data-table-filters/<block>`.

## Read before changing the table

| Resource                                          | What it gives you                                    |
| ------------------------------------------------- | ---------------------------------------------------- |
| <https://data-table.openstatus.dev/api/mcp>       | The docs as an MCP server (Streamable HTTP, no auth) |
| <https://data-table.openstatus.dev/llms.txt>      | Index: blocks, install recipes, docs links           |
| <https://data-table.openstatus.dev/llms-full.txt> | Every documentation page in one file                 |
| <https://data-table.openstatus.dev/r/index.md>    | Block catalog with install commands and dependencies |

Any docs page is available as markdown: append `.md` to its URL.

## Things that bite

- `DataTableInfinite` already renders `DataTableProvider`, `ControlsProvider`, and
  `DataTableStoreSync`. The only wrapper you add is `DataTableStoreProvider`.
- nuqs needs **both** `<NuqsAdapter>` in the root layout and a `<Suspense>`
  boundary around the table. Missing either fails silently or crashes.
- Call `generateColumns()` in a `"use client"` file. From a server component
  `tsc` passes and `next build` fails with "Attempted to call generateColumns()
  from the server".
- Use `field.string()`, not `field.string().default("")` — the latter produces
  phantom filters.
- The registry targets Tailwind v4. On v3, class syntax differs and things break
  quietly.
- A `SheetField.type` of `"readonly"` means no filter dropdown; match the filter
  type instead, or generate fields with `generateSheetFields()`.
- `createDataTableQueryOptions` defaults to a same-origin `fetch` and a SuperJSON
  body. For anyone else's API, pass `transport` (base URL, headers, credentials,
  `parseResponse`) and a `pagination` strategy — the default cursor is a
  millisecond timestamp, which is wrong for an offset API.
