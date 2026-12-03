import { createHash } from "node:crypto";
import { parseSemver } from "../src/lib/table-schema/manifest";

/**
 * The logic behind `pnpm --filter @dtf/registry spec:lock <version>`.
 *
 * Every published manifest spec version is a JSON Schema file in
 * `apps/web/public/schema/`, and a published file never changes. The lock maps
 * each version to the sha256 of its file's exact bytes, and
 * `manifest-versions.test.ts` fails when a locked file no longer matches.
 *
 * Exact bytes, not parsed JSON: a description is part of the spec, and so is
 * the file a validator downloads. Prettier formats the file, so format it
 * before locking it, or the next `pnpm format` changes the bytes and breaks
 * the lock. Line endings are pinned to LF by `.gitattributes`.
 *
 * Kept apart from the entry file (`lock-manifest-schema.ts`) so it is testable
 * without a process or a disk.
 */

export const SCHEMA_BASE_URL = "https://data-table.openstatus.dev/schema/";

const SCHEMA_FILE_NAME = /^table-manifest\.v(.+)\.json$/;

/** `"0.0.1"` → `"table-manifest.v0.0.1.json"`. */
export function schemaFileName(version: string): string {
  return `table-manifest.v${version}.json`;
}

/** The version in a schema file name, or `null` when the name is not one. */
export function versionFromFileName(name: string): string | null {
  const version = SCHEMA_FILE_NAME.exec(name)?.[1];
  return version !== undefined && parseSemver(version) ? version : null;
}

/** Semver order for plain `MAJOR.MINOR.PATCH`. Throws on anything else. */
export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) {
    throw new Error(`Not a semver version: ${!left ? a : b}`);
  }
  return (
    left.major - right.major ||
    left.minor - right.minor ||
    left.patch - right.patch
  );
}

/** sha256 of the exact bytes, as lowercase hex. */
export function hashSchemaBytes(bytes: Uint8Array | string): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Version → sha256 of that version's schema file. */
export type SchemaLock = Record<string, string>;

export const IMMUTABLE_SCHEMA_MESSAGE =
  "a published schema file changed: publish a new version instead (see apps/web/public/schema/README.md)";

/** Parse the lock file's text. Throws on anything but a version → hex map. */
export function parseLock(text: string): SchemaLock {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("The schema lock must be a JSON object");
  }
  const lock: SchemaLock = {};
  for (const [version, hash] of Object.entries(value)) {
    if (!parseSemver(version)) {
      throw new Error(`The schema lock has a non-semver key ${version}`);
    }
    if (typeof hash !== "string" || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error(`The schema lock entry for ${version} is not a sha256`);
    }
    lock[version] = hash;
  }
  return lock;
}

/** The lock file's text: versions in semver order, Prettier-stable. */
export function serializeLock(lock: SchemaLock): string {
  const sorted = Object.fromEntries(
    Object.keys(lock)
      .sort(compareSemver)
      .map((version) => [version, lock[version]]),
  );
  return `${JSON.stringify(sorted, null, 2)}\n`;
}

export type AddLockEntryResult =
  | { ok: true; lock: SchemaLock; changed: boolean }
  | { ok: false; error: string };

/**
 * Add `version → hash`. An existing entry with a different hash is always
 * refused: a locked version is treated as published, and the fix for a
 * changed published file is a new version, not a new hash. There is
 * deliberately no override flag, so that editing a schema and re-locking it
 * can never happen in one command. For a version that has not been released
 * yet, the lock entry is edited by hand, which shows up in review.
 */
export function addLockEntry(
  lock: SchemaLock,
  version: string,
  hash: string,
): AddLockEntryResult {
  if (!parseSemver(version)) {
    return { ok: false, error: `Not a semver version: ${version}` };
  }
  const existing = lock[version];
  if (existing === hash) return { ok: true, lock, changed: false };
  if (existing !== undefined) {
    return {
      ok: false,
      error: `Version ${version} is already locked with a different hash: ${IMMUTABLE_SCHEMA_MESSAGE}. If ${version} has not been released yet, update its entry in schema-lock.json by hand so the change shows up in review. If it has been released, publish a new version.`,
    };
  }
  return { ok: true, lock: { ...lock, [version]: hash }, changed: true };
}

export const LOCK_USAGE =
  "Usage: spec:lock <version>\n\nRecords the sha256 of apps/web/public/schema/table-manifest.v<version>.json\nin the schema lock. Never changes an existing entry.";

export type LockArgs =
  | { ok: true; version: string }
  | { ok: false; error: string };

export function parseLockArgs(argv: readonly string[]): LockArgs {
  const unknown = argv.find((arg) => arg.startsWith("-"));
  if (unknown) return { ok: false, error: `Unknown option ${unknown}` };
  if (argv.length !== 1) return { ok: false, error: LOCK_USAGE };
  const version = argv[0]!.replace(/^v/, "");
  if (!parseSemver(version)) {
    return { ok: false, error: `Not a semver version: ${argv[0]}` };
  }
  return { ok: true, version };
}

export type LockIO = {
  /** The schema file's bytes, or `null` when it does not exist. */
  readSchema: (fileName: string) => Uint8Array | null;
  /** The lock file's text, or `null` when it does not exist. */
  readLock: () => string | null;
  writeLock: (text: string) => void;
  stdout: (text: string) => void;
  stderr: (text: string) => void;
};

/** Run the command. Returns the exit code. */
export function runLock(argv: readonly string[], io: LockIO): number {
  const args = parseLockArgs(argv);
  if (!args.ok) {
    io.stderr(args.error);
    return 2;
  }

  const fileName = schemaFileName(args.version);
  const bytes = io.readSchema(fileName);
  if (!bytes) {
    io.stderr(`No schema file apps/web/public/schema/${fileName}`);
    return 1;
  }

  const lockText = io.readLock();
  const result = addLockEntry(
    lockText === null ? {} : parseLock(lockText),
    args.version,
    hashSchemaBytes(bytes),
  );
  if (!result.ok) {
    io.stderr(result.error);
    return 1;
  }
  if (!result.changed) {
    io.stdout(`${args.version} is already locked; nothing to do.`);
    return 0;
  }
  io.writeLock(serializeLock(result.lock));
  io.stdout(`Locked ${args.version} (${result.lock[args.version]}).`);
  return 0;
}
