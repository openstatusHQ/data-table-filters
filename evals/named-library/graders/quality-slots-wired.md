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

## Criterion: the command palette and the row detail sheet are wired in, not only installed

1. A command palette component for typing filters is rendered as part of the `/logs` table, and it is given the same filter definition the table uses (not a second hand-written list).
2. A row detail sheet (side panel) is rendered as part of the `/logs` table and shows the fields of the clicked row.
3. Clicking a row is what opens the sheet: either the table component is given the sheet (for example through a slot prop) or there is an explicit row click handler that selects the row.

Files that merely exist in the path listing do not count; the source under `src/app/` must use them.
