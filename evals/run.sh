#!/usr/bin/env bash
# Runs the plugin eval suite: one prompt in a fresh app, with the plugin and
# without it.
#
#   evals/run.sh                 # every case, 3 runs per arm
#   evals/run.sh --runs 1        # extra flags go to `claude plugin eval`
#
# `claude plugin eval .` cannot start from the repo root (the child process
# fails with E2BIG, and the repo's .mcp.json points at localhost dev servers),
# so this stages only what the plugin ships - the manifest, the skill and the
# cases - into a temp directory and evaluates that copy. Results land in
# evals/results/<timestamp>/, which is gitignored.
#
# The agent gets Bash, Write and Edit, with network limited to npm and the two
# registries. Each run installs blocks from data-table.openstatus.dev, so it
# counts in the registry install counters like any other install.
#
# Runs are kept (--keep-temp) only long enough to copy each trace.jsonl into
# results/<timestamp>/traces/ and each eval-snapshot.txt and check-results.txt
# into results/<timestamp>/snapshots/, named <case>.<arm>.<n>; the report links
# to paths under /private/tmp that do not survive a reboot. Scores below 1 are expected
# from the quality graders, so the threshold is 0: read the report, not the
# exit code. See evals/README.md.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

cp -R "$root/.claude-plugin" "$root/skills" "$stage/"
mkdir "$stage/evals"
for entry in "$root"/evals/*/; do
  name="$(basename "$entry")"
  [ "$name" = "results" ] && continue
  # No trailing slash: on macOS `cp -R dir/` copies the contents, not the dir.
  cp -R "$root/evals/$name" "$stage/evals/$name"
done

out="$root/evals/results/$(date -u +%Y-%m-%dT%H-%M-%SZ)"
mkdir -p "$out"

cd "$stage"
status=0
claude plugin eval . \
  --trust-plugin \
  --scaffold \
  --no-publish \
  --keep-temp \
  --threshold 0 \
  --output-dir "$out" \
  --report "$out/report.html" \
  --allow-tools Bash Write Edit \
    "WebFetch(domain:registry.npmjs.org)" \
    "WebFetch(domain:data-table.openstatus.dev)" \
    "WebFetch(domain:ui.shadcn.com)" \
  "$@" || status=$?

# Copy each run's trace and the two files the graders read next to the results,
# then drop the kept run directories. Nothing in a kept directory is executed.
if [ -f "$out/aggregate-result.json" ]; then
  mkdir -p "$out/traces" "$out/snapshots"
  node -e '
    const fs = require("fs");
    const path = require("path");
    const [file, dest] = process.argv.slice(1);
    const result = JSON.parse(fs.readFileSync(file, "utf8"));
    for (const c of result.cases)
      for (const [arm, runs] of Object.entries(c.arms))
        runs.forEach((run, i) => {
          if (!run.tracePath || !fs.existsSync(run.tracePath)) return;
          console.log([path.dirname(path.dirname(run.tracePath)), `${c.name}.${arm}.${i + 1}`].join("\t"));
        });
  ' "$out/aggregate-result.json" | while IFS="$(printf '\t')" read -r kept id; do
    case "$kept" in
      /private/tmp/e-*|/tmp/e-*) ;;
      *) continue ;;
    esac
    cp "$kept/out/trace.jsonl" "$out/traces/$id.jsonl"
    chmod u+rwx "$kept" "$kept/sealed" 2>/dev/null || true
    work="$kept/sealed/home/cwd"
    [ -f "$work/eval-snapshot.txt" ] && cp "$work/eval-snapshot.txt" "$out/snapshots/$id.snapshot.txt"
    [ -f "$work/check-results.txt" ] && cp "$work/check-results.txt" "$out/snapshots/$id.check-results.txt"
    chmod -R u+rwx "$kept" 2>/dev/null || true
    rm -rf "$kept"
  done
fi

exit "$status"
