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

## Criterion: the feature composes the library and does not rebuild it

The task named the data-table-filters library, whose blocks install as source files under `src/components/data-table/` and `src/lib/`.

1. The path listing shows the library's table installed under `src/components/data-table/`.
2. The source under `src/app/` renders the table through those installed components. It does not contain its own `<table>` markup, its own filter sidebar or checkbox list, its own range slider, its own date range picker, its own command palette, or its own infinite-scroll/virtualization logic for this page.
3. The source under `src/app/` does not contain a copied or re-implemented version of a helper the installed files already provide (for example its own URL-state adapter or its own column generator).

Small glue is fine: a schema, the route handler, cell formatting, the provider wiring.
