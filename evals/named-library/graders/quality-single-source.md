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

## Criterion: the filterable columns are declared once

1. There is one definition (a schema, a config object or an array) that names the columns and says, per column, how it is filtered and whether it is sortable.
2. The table columns, the filter controls and the URL-state parsers are all derived from that one definition, or from values generated from it.
3. Adding a sixth filterable column would mean editing that one definition, plus at most the row type and server-side query code. If the same list of fields is spelled out by hand in two or more places that must be kept in sync (for example one column array, a separate list of filter controls and a separate list of URL params), FAIL.

How to read the code for this criterion:

- Values produced by a function that takes the definition count as derived from it. For example `generateColumns(schema.definition)`, `generateFilterFields(schema.definition)` and `generateFilterSchema(schema.definition, { sort: ... })` are three derivations of one definition, not three lists. The same holds for hand-written code that maps over one config array.
- Entries for state that is not a column (the sort, a page size, a cursor, the selected row) are not a second list.
- A custom control or cell for a single column (for example one date range picker component) is not a second list.
- A type or an array of allowed values that the definition itself imports and uses is part of the definition.
