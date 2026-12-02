/**
 * Lock the JSON Schema file of a NEW manifest spec version.
 *
 *   pnpm --filter @dtf/registry spec:lock <version>
 *
 * Run `pnpm format` first: the lock is the sha256 of the file's exact bytes.
 * It never changes an existing entry (see `addLockEntry`).
 * See apps/web/public/schema/README.md. The logic lives in
 * `manifest-schema-lock.ts`; this file only wires it to the disk.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { runLock } from "./manifest-schema-lock";

const SCHEMA_DIR = new URL("../../../apps/web/public/schema/", import.meta.url);
const LOCK_FILE = new URL(
  "../src/lib/table-schema/__fixtures__/manifest-spec/schema-lock.json",
  import.meta.url,
);

process.exitCode = runLock(process.argv.slice(2), {
  readSchema: (fileName) => {
    const file = new URL(fileName, SCHEMA_DIR);
    return existsSync(file) ? readFileSync(file) : null;
  },
  readLock: () =>
    existsSync(LOCK_FILE) ? readFileSync(LOCK_FILE, "utf8") : null,
  writeLock: (text) => writeFileSync(LOCK_FILE, text),
  stdout: (text) => process.stdout.write(`${text}\n`),
  stderr: (text) => process.stderr.write(`${text}\n`),
});
