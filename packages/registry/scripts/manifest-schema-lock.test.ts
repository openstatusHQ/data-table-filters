import { describe, expect, it } from "vitest";
import {
  addLockEntry,
  compareSemver,
  hashSchemaBytes,
  parseLock,
  parseLockArgs,
  runLock,
  schemaFileName,
  serializeLock,
  versionFromFileName,
  type LockIO,
} from "./manifest-schema-lock";

const HASH_A = "a".repeat(64);
const HASH_B = "b".repeat(64);

describe("schema file names", () => {
  it("round-trips a version", () => {
    expect(schemaFileName("0.0.1")).toBe("table-manifest.v0.0.1.json");
    expect(versionFromFileName("table-manifest.v0.0.1.json")).toBe("0.0.1");
    expect(versionFromFileName("table-manifest.v12.3.40.json")).toBe("12.3.40");
  });

  it.each([
    "README.md",
    "table-manifest.json",
    "table-manifest.v1.json",
    "table-manifest.v0.0.1-rc.1.json",
    "table-manifest.0.0.1.json",
    "other.v0.0.1.json",
  ])("rejects %s", (name) => {
    expect(versionFromFileName(name)).toBeNull();
  });
});

describe("compareSemver", () => {
  it("orders numerically, not lexically", () => {
    expect(
      ["0.10.0", "0.2.0", "1.0.0", "0.0.9", "0.0.10"].sort(compareSemver),
    ).toEqual(["0.0.9", "0.0.10", "0.2.0", "0.10.0", "1.0.0"]);
  });

  it("throws on a non-semver input", () => {
    expect(() => compareSemver("0.0.1", "x")).toThrow(/x/);
  });
});

describe("hashSchemaBytes", () => {
  it("is the sha256 of the exact bytes", () => {
    expect(hashSchemaBytes("")).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    // A line ending is a change.
    expect(hashSchemaBytes("{}\n")).not.toBe(hashSchemaBytes("{}\r\n"));
    expect(hashSchemaBytes(new TextEncoder().encode("{}\n"))).toBe(
      hashSchemaBytes("{}\n"),
    );
  });
});

describe("addLockEntry", () => {
  it("adds a new version", () => {
    expect(addLockEntry({ "0.0.1": HASH_A }, "0.0.2", HASH_B)).toEqual({
      ok: true,
      changed: true,
      lock: { "0.0.1": HASH_A, "0.0.2": HASH_B },
    });
  });

  it("is a no-op for the same hash", () => {
    const lock = { "0.0.1": HASH_A };
    expect(addLockEntry(lock, "0.0.1", HASH_A)).toEqual({
      ok: true,
      changed: false,
      lock,
    });
  });

  it("refuses to overwrite an existing entry", () => {
    const result = addLockEntry({ "0.0.1": HASH_A }, "0.0.1", HASH_B);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("publish a new version instead");
      expect(result.error).toContain("--force");
    }
  });

  it("overwrites with force", () => {
    expect(
      addLockEntry({ "0.0.1": HASH_A }, "0.0.1", HASH_B, { force: true }),
    ).toEqual({ ok: true, changed: true, lock: { "0.0.1": HASH_B } });
  });

  it("refuses a non-semver version", () => {
    expect(addLockEntry({}, "latest", HASH_A).ok).toBe(false);
  });
});

describe("lock file text", () => {
  it("serializes in semver order and parses back", () => {
    const text = serializeLock({ "0.10.0": HASH_B, "0.2.0": HASH_A });
    expect(text).toBe(
      `{\n  "0.2.0": "${HASH_A}",\n  "0.10.0": "${HASH_B}"\n}\n`,
    );
    expect(parseLock(text)).toEqual({ "0.2.0": HASH_A, "0.10.0": HASH_B });
  });

  it.each([
    ["an array", "[]"],
    ["a non-semver key", `{ "v1": "${HASH_A}" }`],
    ["a non-hash value", `{ "0.0.1": "abc" }`],
  ])("rejects %s", (_name, text) => {
    expect(() => parseLock(text)).toThrow();
  });
});

describe("parseLockArgs", () => {
  it.each([
    [["0.0.2"], { ok: true, version: "0.0.2", force: false }],
    [["v0.0.2"], { ok: true, version: "0.0.2", force: false }],
    [["0.0.2", "--force"], { ok: true, version: "0.0.2", force: true }],
    [["--force", "0.0.2"], { ok: true, version: "0.0.2", force: true }],
  ])("parses %j", (argv, expected) => {
    expect(parseLockArgs(argv)).toEqual(expected);
  });

  it.each([[[]], [["0.0.1", "0.0.2"]], [["0.0"]], [["0.0.2", "--yes"]]])(
    "refuses %j",
    (argv) => {
      expect(parseLockArgs(argv).ok).toBe(false);
    },
  );
});

describe("runLock", () => {
  function memory(files: Record<string, string>, lock: string | null) {
    const out: string[] = [];
    const err: string[] = [];
    const state = { lock };
    const io: LockIO = {
      readSchema: (name) =>
        name in files ? new TextEncoder().encode(files[name]) : null,
      readLock: () => state.lock,
      writeLock: (text) => {
        state.lock = text;
      },
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
    };
    return { io, out, err, state };
  }

  it("locks a new version, creating the lock file", () => {
    const { io, state } = memory(
      { "table-manifest.v0.0.1.json": "{}\n" },
      null,
    );
    expect(runLock(["0.0.1"], io)).toBe(0);
    expect(parseLock(state.lock!)).toEqual({
      "0.0.1": hashSchemaBytes("{}\n"),
    });
  });

  it("refuses a changed published file without --force, and leaves the lock", () => {
    const lock = serializeLock({ "0.0.1": HASH_A });
    const { io, err, state } = memory(
      { "table-manifest.v0.0.1.json": "{}\n" },
      lock,
    );
    expect(runLock(["0.0.1"], io)).toBe(1);
    expect(err.join("\n")).toContain("publish a new version instead");
    expect(state.lock).toBe(lock);

    expect(runLock(["0.0.1", "--force"], io)).toBe(0);
    expect(parseLock(state.lock!)["0.0.1"]).toBe(hashSchemaBytes("{}\n"));
  });

  it("fails when the schema file does not exist", () => {
    const { io, err } = memory({}, null);
    expect(runLock(["0.0.2"], io)).toBe(1);
    expect(err.join("\n")).toContain("table-manifest.v0.0.2.json");
  });

  it("prints usage for bad arguments", () => {
    const { io, err } = memory({}, null);
    expect(runLock([], io)).toBe(2);
    expect(err.join("\n")).toContain("Usage");
  });
});
