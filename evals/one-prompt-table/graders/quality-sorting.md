---
type: llm
weight: 1
focus:
  source: file
  path: eval-snapshot.txt
---

You are grading source code. The file you were given, `eval-snapshot.txt`, has three parts: the project's dependency names, the paths of every file under `src/`, and the full source of every file under `src/app/` (each introduced by a `===== path =====` line). The page being graded is the log table at `/logs`. The log rows have the fields `id`, `timestamp`, `level`, `method`, `host`, `pathname`, `status`, `latency`, `region`.

The table may be written by hand or composed from an installed table library; both are acceptable and neither is better. Files outside `src/app/` are listed by path only: do not guess at their contents, and do not fail the code for delegating work to them. Where the code declares behaviour through a library's configuration (for example `.filterable("checkbox")`, `.filterable("slider", ...)`, `.filterable("timerange")`, `.sortable()`, or a filter field list with `type: "checkbox"`), treat the declaration as the behaviour.

If the code uses the data-table-filters schema presets, read them as what they expand to: `col.presets.logLevel()`, `.httpMethod()` and `.httpStatus()` are multi-select checkbox filters; `col.presets.latency()` is a two-ended slider filter and sortable; `col.presets.duration()` is a two-ended slider filter (sortable only with `.sortable()`); `col.presets.timestamp()` is a time range filter and sortable. `.notFilterable()` turns a filter off.

Judge only what the criterion below asks. Answer PASS only if every numbered condition holds; otherwise FAIL.

## Criterion: sorting covers the two requested columns

1. The table can be sorted by `latency`, ascending and descending.
2. The table can be sorted by `timestamp`, ascending and descending.
3. The sort is applied to the whole filtered result, not only to the rows of the page currently loaded. If rows come from an API route in pages, the route must do the sorting.
