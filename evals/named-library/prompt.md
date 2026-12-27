---
tags: [e2e]
runs: 3
max_turns: 150
timeout_seconds: 2700
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
---

This is a Next.js app with shadcn/ui already set up (see `components.json`). The request logs are in `src/data/logs.json`.

Use data-table-filters (https://data-table.openstatus.dev) to add a log viewer at `/logs`:

- an API route that serves the logs in pages, with the filtering, sorting and facet counts done on the server
- the infinite-scroll table reading from that route
- faceted filters for `level`, `method` and `region`, a slider for `latency` and a time range for `timestamp`
- the command palette for typing filters
- the row detail sheet when a row is clicked
- filter state in the URL

When you are done, run the project's `tsc --noEmit` and `next build --webpack`, fix what they report, and write the final exit code of each to `check-results.txt` as two lines: `typecheck=<code>` and `build=<code>`. Use `--webpack` for the build: Turbopack cannot open a local port in this sandbox.

Keep the code you write for this feature under `src/app/` (components you install can stay wherever their installer puts them). As the very last step, after the checks pass, run `node scripts/snapshot.mjs`: it copies your source into `eval-snapshot.txt` for review. Do not edit that script or its output.
