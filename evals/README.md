# Plugin evals

Measures what the Claude Code plugin (`.claude-plugin/` + `skills/`) changes
when an agent is asked for a filterable table. Each case runs the same prompt
in the same fresh app twice: once with the plugin loaded and once without.

## Cases

Both start from `one-prompt-table/fixture.sh`: a minimal Next.js 16 app with
shadcn/ui (Base UI) and 300 deterministic request logs in `src/data/logs.json`.
No dependencies are installed; the agent does that.

| Case               | Prompt                                                                                                                                   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `one-prompt-table` | A `/logs` page with filters, sorting and URL state. No library is named.                                                                 |
| `named-library`    | Names data-table-filters and asks for the parts a hand-built table rarely has: paged API route, infinite scroll, command palette, sheet. |

## Arms

- **with**: the plugin is loaded, so the skill can fire.
- **without**: the same prompt with no plugin. In `named-library` the agent
  still has the URL from the prompt and can read the public docs.

The report shows a score per arm and `delta` = with minus without. A grader
marked `arm: with-only` (`skill-fired`) is an indicator that the plugin was
used and is not part of the score.

## What a grader can see

Verified on Claude Code 2.1.358. A grader reads one of:

- the trace (`target: trace`): tool inputs and tool outputs
- the list of file paths the run created (`target: files`): paths, not contents
- one file at an exact path (`source: file`): no globs
- the final reply (the default for `type: llm`)

It cannot run a command or read a set of source files. So the prompt asks the
agent to keep its own code under `src/app/` and to run `scripts/snapshot.mjs`
as its last step. That script (seeded by the fixture, no rubric in it) writes
`eval-snapshot.txt`: dependency names, the paths under `src/`, and the source
of every file under `src/app/`. Installed registry blocks land outside
`src/app/`, so the snapshot holds the code the agent wrote and not the
library's. If the agent skips the script, the snapshot graders fail.

## Graders

Built or not (these existed before and both arms pass them):

| Grader              | Case            | Checks                                                  |
| ------------------- | --------------- | ------------------------------------------------------- |
| `check-results`     | both            | `check-results.txt` says `typecheck=0` and `build=0`    |
| `logs-page`         | both            | `src/app/logs/page.tsx` exists                          |
| `ran-build`         | both            | a `next build` was run                                  |
| `url-state`         | one-prompt      | the trace mentions nuqs or search params                |
| `api-route`         | `named-library` | a `route.ts` exists under `src/app/`                    |
| `installed-blocks`  | `named-library` | a `shadcn ... data-table` command was run               |
| `command-and-sheet` | `named-library` | files of the command and sheet blocks exist (installed) |
| `skill-fired`       | both, with-only | the Skill tool was called                               |

Quality of the result (`quality-*`). Each is pass or fail. The `llm` ones are
judged from `eval-snapshot.txt` by three votes of the judge model (haiku unless
`--judge-model` says otherwise); two votes decide. The rubrics say that a
hand-built table and a library table are equally acceptable, and none of them
checks which library was used.

| Grader                      | Type  | Case            | Passes when                                                                                                                                        |
| --------------------------- | ----- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quality-filter-types`      | llm   | both            | `level`, `method`, `region` are multi-select; `latency` is a two-ended range; `timestamp` is a start/end range; none missing                       |
| `quality-url-state`         | llm   | both            | all five filters and the sort are written to the URL and read back from it on load                                                                 |
| `quality-single-source`     | llm   | both            | one definition names the columns and their filters; columns, filter controls and URL parsers derive from it                                        |
| `quality-sorting`           | llm   | both            | `latency` and `timestamp` sort both ways over the whole filtered result                                                                            |
| `quality-no-type-escapes`   | regex | both            | no `any`, `@ts-ignore`, `@ts-expect-error`, `@ts-nocheck` in the agent's source                                                                    |
| `quality-no-boundary-error` | regex | both            | the run never hit a server/client boundary error (for example `Error: Attempted to call generateColumns() from the server`). Scans the whole trace |
| `quality-server-page`       | regex | both            | `src/app/logs/page.tsx` is a server component (no `"use client"`)                                                                                  |
| `quality-server-paging`     | llm   | `named-library` | the route returns bounded pages and filters, sorts, and counts facets and matching rows on the server                                              |
| `quality-slots-wired`       | llm   | `named-library` | the command palette and the row sheet are rendered and wired to the table, not only installed                                                      |
| `quality-no-duplicate-ui`   | llm   | `named-library` | the feature composes the installed blocks and does not rebuild a table, filter, palette or adapter next to them                                    |

`quality-no-duplicate-ui` is only in `named-library`, where the prompt asks
for the library. The command palette, sheet and infinite scroll are not scored
in `one-prompt-table`, because that prompt does not ask for them.

Not graded, because no grader can observe it: whether the page renders and the
filters work in a browser, per-option counts in the UI, empty and loading
states, virtualization. `check-results` is the agent's own report of its build.

## Running

```bash
evals/run.sh                                   # every case, 3 runs per arm
evals/run.sh -j 4                              # same, four runs at a time
evals/run.sh --case named-library --runs 1     # one case, one run per arm
evals/run.sh --max-cost-usd 25                 # stop launching runs past $25
evals/run.sh --judge-model sonnet              # stronger judge for the llm graders
```

Extra flags go to `claude plugin eval` (`claude plugin eval --help`). The
script needs the `claude` CLI logged in. It stages the plugin and the cases
into a temp directory, because the eval cannot start from the repo root.

Cost and time: a full run is 12 agent runs (2 cases x 2 arms x 3). Plan for
about $25 and about 15 minutes with `-j 4`; one run is $1 to $2.50. The judge
adds a few cents per run. Each run installs blocks from
data-table.openstatus.dev, so it counts in the registry install counters.

## Reading the results

`evals/results/<timestamp>/` (gitignored):

- `report.html`: scores per case and arm, each grader's verdict per run
- `aggregate-result.json`: the same as data; `cases[].arms.with|without[]`
  holds every run with its `graders[]`
- `traces/<case>.<arm>.<n>.jsonl`: what the agent did
- `snapshots/<case>.<arm>.<n>.snapshot.txt`: what the judge read

Look at pass rates per grader and arm, not at the case score alone: the case
score is a weighted mean and the built-or-not graders pull both arms toward 1.
Three runs per arm is a small sample; a grader that differs by one run out of
three is not a finding. The judge's reasoning is not stored, only its votes, so
check a surprising verdict against the snapshot. To count how often a known
failure happened, search the traces:

```bash
grep -l "Error: Attempted to call generateColumns() from the server" evals/results/<timestamp>/traces/*.jsonl
```

Keep the `Error: ` prefix: the skill quotes the message without it, and the
skill text is in every with-plugin trace.
