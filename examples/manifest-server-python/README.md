# manifest-server-python

A table endpoint written in Python (3.11+, standard library only: `http.server`
and `sqlite3`) that `<DataTableRemote />` renders without any TypeScript on the
server. It exists to show the manifest and wire contract can be implemented from
the spec alone.

## Run it

```bash
python3 server.py                     # http://127.0.0.1:8787
python3 server.py --port 9000 --host 0.0.0.0
python3 server.py --api-key s3cret    # every request needs Authorization: Bearer s3cret
python3 -m unittest -v                # the tests (they start their own server)
```

On start it seeds an in-memory SQLite `orders` table with 3,000 deterministic
rows: `id`, `created_at`, `status`, `amount`, `quantity`, `customer`, `product`
and `express`.

| Route                    | Returns                                                    |
| ------------------------ | ---------------------------------------------------------- |
| `GET /api/orders/schema` | The manifest, as plain JSON with an `ETag`                 |
| `GET /api/orders`        | One page of rows: `{ data, meta, nextCursor, prevCursor }` |

Both routes send `Access-Control-Allow-Origin: *` and answer `OPTIONS`
preflights, so a table on another origin can call them.

## Point the table at it

The rows are plain JSON rather than SuperJSON. `DataTableRemote` detects that on
its own and turns the ISO `created_at` strings back into `Date`s from the
manifest's schema, so no parser is needed.

```tsx
"use client";

import { DataTableRemote } from "@/components/data-table/data-table-remote";
import { opaqueCursorPagination } from "@/lib/data-table";

// A module constant: the table memoizes on it.
const pagination = opaqueCursorPagination();

export function Orders() {
  return (
    <DataTableRemote
      manifestEndpoint="http://localhost:8787/api/orders/schema"
      pagination={pagination}
    />
  );
}
```

The data endpoint defaults to the manifest URL with `/schema` removed. Started
with `--api-key`, both requests need the header. Define the transport as a
module constant too, so the table can keep its memoized queries:

```tsx
const headers = { Authorization: "Bearer s3cret" };
const transport = { headers };

export function OrdersWithKey() {
  return (
    <DataTableRemote
      manifestEndpoint="http://localhost:8787/api/orders/schema"
      pagination={pagination}
      transport={transport}
      manifestOptions={{ headers }}
    />
  );
}
```

A key in browser code is not a secret, so use this for local testing only.

Leaving out `pagination` also works. The default timestamp strategy sends
`cursor=<epoch ms>&direction=next`, and the server answers in that mode: rows
are ordered by `created_at` first, the chosen sort only breaks ties (as
`createDrizzleHandler` does), and `nextCursor` is a number. With
`opaqueCursorPagination` the sort applies to the whole table.

To check it with the conformance CLI:

```bash
pnpm --filter @dtf/registry conformance http://127.0.0.1:8787/api/orders/schema
```

## What it implements

| Contract item                      | Status                                                                           |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `checkbox` (enum, number, boolean) | `?status=paid,shipped`, `?quantity=1,3`, `?express=true`                         |
| `input`                            | Case-insensitive substring, wildcards literal                                    |
| `slider`                           | `?amount=100-500`, inclusive; a single value is a one-point range                |
| `timerange`                        | `?created_at=<ms>-<ms>`, inclusive; a single value is that day in UTC            |
| Filter operators (spec 0.1.0)      | `?status=!paid`, `?customer==Ada Hopper`, `?amount=>=100`; `~` marks a literal   |
| `sort`                             | `?sort=<key>.<asc\|desc>` on sortable columns; anything else uses the default    |
| `size`                             | Default 40, clamped to 1 to 200                                                  |
| Forward cursor                     | Keyset over (sort column, `id`), or epoch ms in timestamp mode                   |
| `meta.facets`                      | SQL `GROUP BY` for checkboxes, `MIN`/`MAX` for the slider                        |
| `totalRowCount`, `filterRowCount`  | SQL `COUNT(*)`                                                                   |
| `uuid`, `live`, unknown params     | Ignored                                                                          |
| `chart`                            | Declared `false`; no `chartData` is sent                                         |
| `backwardPagination`               | Declared `false`; `prevCursor` is always `null`, and `direction=prev` gets a 400 |
| `actions`                          | Declared `false`                                                                 |

Facets follow the three-pass rule in the Data Layer docs: slider bounds ignore
slider filters, and everything else uses every filter. Every filter value is a
bound SQL parameter. A query key is used only to look up a column in `COLUMNS`,
so an unknown key is ignored and never reaches the SQL text.
