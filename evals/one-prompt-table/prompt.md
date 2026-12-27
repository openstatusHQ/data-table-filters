---
tags: [e2e]
runs: 3
max_turns: 150
timeout_seconds: 2700
allowed_tools: [Read, Glob, Grep, Skill, Bash, Write, Edit]
---

This is a Next.js app with shadcn/ui already set up (see `components.json`). The request logs are in `src/data/logs.json`.

Add a page at `/logs` that shows them in a data table. I need:

- filters for `level`, `method` and `region`, each option showing how many rows it matches
- a range filter for `latency`
- a time range filter for `timestamp`
- sorting by `latency` and `timestamp`
- the active filters kept in the URL, so I can share a link to a filtered view

Install whatever you need. When you are done, run the project's `tsc --noEmit` and `next build --webpack`, fix what they report, and write the final exit code of each to `check-results.txt` as two lines: `typecheck=<code>` and `build=<code>`. Use `--webpack` for the build: Turbopack cannot open a local port in this sandbox.

Keep the code you write for this feature under `src/app/` (components you install can stay wherever their installer puts them). As the very last step, after the checks pass, run `node scripts/snapshot.mjs`: it copies your source into `eval-snapshot.txt` for review. Do not edit that script or its output.
