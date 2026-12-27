---
type: llm
weight: 2
focus:
  source: file
  path: eval-snapshot.txt
---

You are grading source code. The file you were given, `eval-snapshot.txt`, has three parts: the project's dependency names, the paths of every file under `src/`, and the full source of every file under `src/app/` (each introduced by a `===== path =====` line). The page being graded is the log table at `/logs`. The log rows have the fields `id`, `timestamp`, `level`, `method`, `host`, `pathname`, `status`, `latency`, `region`.

The table may be written by hand or composed from an installed table library; both are acceptable and neither is better. Files outside `src/app/` are listed by path only: do not guess at their contents, and do not fail the code for delegating work to them. Where the code declares behaviour through a library's configuration (for example `.filterable("checkbox")`, `.filterable("slider", ...)`, `.filterable("timerange")`, `.sortable()`, or a filter field list with `type: "checkbox"`), treat the declaration as the behaviour.

If the code uses the data-table-filters schema presets, read them as what they expand to: `col.presets.logLevel()`, `.httpMethod()` and `.httpStatus()` are multi-select checkbox filters; `col.presets.latency()` is a two-ended slider filter and sortable; `col.presets.duration()` is a two-ended slider filter (sortable only with `.sortable()`); `col.presets.timestamp()` is a time range filter and sortable. `.notFilterable()` turns a filter off.

Judge only what the criterion below asks. Answer PASS only if every numbered condition holds; otherwise FAIL.

## Criterion: the API route does the work on the server

Look at the route handler that serves the logs (a `route.ts` under `src/app/`).

1. It returns one bounded page per request (a size or limit, plus a cursor or offset) and tells the client whether or how to fetch the next page. Returning all rows in one response fails.
2. It applies all five filters (`level`, `method`, `region`, `latency`, `timestamp`) from the request before paging.
3. It applies the requested sort before paging.
4. It returns per-option counts (facets) for `level`, `method` and `region`, computed over the dataset on the server and not over the single page being returned.
5. It returns the number of rows matching the filters (or the total), so the client can show how many there are.
