import { readdirSync, readFileSync, statSync } from "node:fs";
import Ajv2020, { type SchemaObject } from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import {
  compareSemver,
  hashSchemaBytes,
  IMMUTABLE_SCHEMA_MESSAGE,
  parseLock,
  SCHEMA_BASE_URL,
  schemaFileName,
  versionFromFileName,
} from "../../../scripts/manifest-schema-lock";
import {
  DEFAULT_CAPABILITIES,
  parseSemver,
  parseTableManifest,
  TABLE_MANIFEST_SCHEMA_URL,
  TABLE_MANIFEST_VERSION,
} from "./manifest";

/**
 * The version contract of the manifest spec.
 *
 * Every published spec version is its own JSON Schema file in
 * `apps/web/public/schema/`, frozen once released (see the README there).
 * This file makes sure a release cannot silently break that contract:
 *
 * - every schema file is named, identified and versioned consistently;
 * - the code's current version is the newest published one;
 * - no published file changes (the lock);
 * - manifests exactly as an endpoint of each published version sends them
 *   (the frozen fixtures) are still read by the current parser, which is the
 *   test that fails when a change stops reading an older endpoint.
 */

const SCHEMA_DIR = new URL(
  "../../../../../apps/web/public/schema/",
  import.meta.url,
);
const FIXTURE_DIR = new URL("./__fixtures__/manifest-spec/", import.meta.url);
const LOCK_FILE = new URL("schema-lock.json", FIXTURE_DIR);

type JsonSchemaFile = SchemaObject & {
  properties?: { version?: { const?: unknown } };
};

type FixtureManifest = {
  version?: unknown;
  primaryKey: string;
  schema: { columns: { key: string; kind: string }[] };
  capabilities?: Record<string, unknown>;
  defaults?: unknown;
  auth?: unknown;
  [key: string]: unknown;
};

function readJson<T>(url: URL): T {
  return JSON.parse(readFileSync(url, "utf8")) as T;
}

// Only `*.json` is a schema file: the README and anything else is ignored.
const schemaFiles = readdirSync(SCHEMA_DIR)
  .filter((name) => name.endsWith(".json"))
  .sort();

// Files whose name is well formed, keyed by version.
const schemaByVersion = new Map<string, JsonSchemaFile>(
  schemaFiles.flatMap((name) => {
    const version = versionFromFileName(name);
    return version
      ? [[version, readJson<JsonSchemaFile>(new URL(name, SCHEMA_DIR))]]
      : [];
  }),
);
const versions = [...schemaByVersion.keys()].sort(compareSemver);

function compile(version: string) {
  const ajv = new Ajv2020({ allErrors: true, allowUnionTypes: true });
  return ajv.compile(schemaByVersion.get(version)!);
}

const fixtureDirs = readdirSync(FIXTURE_DIR)
  .filter((name) => statSync(new URL(name, FIXTURE_DIR)).isDirectory())
  .sort();

function fixtureFiles(version: string): string[] {
  return readdirSync(new URL(`v${version}/`, FIXTURE_DIR))
    .filter((name) => name.endsWith(".json"))
    .sort();
}

function readFixture(version: string, name: string): FixtureManifest {
  return readJson<FixtureManifest>(new URL(`v${version}/${name}`, FIXTURE_DIR));
}

describe("published schema files", () => {
  it("there is at least one", () => {
    expect(versions.length).toBeGreaterThan(0);
  });

  it.each(schemaFiles)("%s is named table-manifest.v<semver>.json", (name) => {
    expect(versionFromFileName(name)).not.toBeNull();
  });

  describe.each(versions)("v%s", (version) => {
    const file = schemaFileName(version);
    const schema = schemaByVersion.get(version)!;

    it("is identified by the URL it is served at", () => {
      expect(schema.$id).toBe(`${SCHEMA_BASE_URL}${file}`);
    });

    it("pins `version` to the version in its file name", () => {
      expect(schema.properties?.version?.const).toBe(version);
    });

    it("compiles under JSON Schema 2020-12", () => {
      expect(() => compile(version)).not.toThrow();
    });
  });
});

describe("the current version", () => {
  it("has a published schema file", () => {
    expect(versions).toContain(TABLE_MANIFEST_VERSION);
  });

  it("is the highest version published", () => {
    expect(versions.at(-1)).toBe(TABLE_MANIFEST_VERSION);
  });

  it("is what TABLE_MANIFEST_SCHEMA_URL points at", () => {
    expect(TABLE_MANIFEST_SCHEMA_URL).toBe(
      `${SCHEMA_BASE_URL}${schemaFileName(TABLE_MANIFEST_VERSION)}`,
    );
  });
});

describe("immutability lock", () => {
  // The exact bytes, as served. The lock script hashes the same way.
  const lock = parseLock(readFileSync(LOCK_FILE, "utf8"));

  it.each(schemaFiles)("%s has a lock entry", (name) => {
    const version = versionFromFileName(name);
    expect(
      version !== null && version in lock,
      `${name} is not in __fixtures__/manifest-spec/schema-lock.json. Format it (pnpm format), then run: pnpm --filter @dtf/registry spec:lock ${version ?? "<version>"}`,
    ).toBe(true);
  });

  it.each(Object.keys(lock))("the lock entry for %s has a file", (version) => {
    expect(
      schemaByVersion.has(version),
      `schema-lock.json locks ${version}, but apps/web/public/schema/${schemaFileName(version)} does not exist. A published version is never removed.`,
    ).toBe(true);
  });

  it.each(Object.entries(lock))(
    "v%s still has its locked bytes",
    (version, hash) => {
      const file = new URL(schemaFileName(version), SCHEMA_DIR);
      const bytes = readFileSync(file);
      expect(
        hashSchemaBytes(bytes),
        `${schemaFileName(version)}: ${IMMUTABLE_SCHEMA_MESSAGE}`,
      ).toBe(hash);
    },
  );
});

describe("frozen fixtures", () => {
  it("every schema version has a fixture directory, and vice versa", () => {
    expect(fixtureDirs).toEqual(versions.map((version) => `v${version}`));
  });

  describe.each(versions)("v%s", (version) => {
    const files = fixtureFiles(version);
    const validate = compile(version);

    it("has at least minimal.json and full.json", () => {
      expect(files).toEqual(
        expect.arrayContaining(["minimal.json", "full.json"]),
      );
    });

    it.each(files)("%s validates against this version's schema", (name) => {
      const fixture = readFixture(version, name);
      const ok = validate(fixture);
      expect(validate.errors ?? []).toEqual([]);
      expect(ok).toBe(true);
    });

    it.each(files)(
      "%s is read by the current parser without warnings or loss",
      (name) => {
        const fixture = readFixture(version, name);
        const warnings: string[] = [];
        const parsed = parseTableManifest(fixture, {
          onWarning: (message) => warnings.push(message),
        });

        expect(warnings).toEqual([]);
        expect(parsed.version).toBe(TABLE_MANIFEST_VERSION);
        expect(parsed.primaryKey).toBe(fixture.primaryKey);
        expect(
          parsed.schema.columns.map(({ key, kind }) => ({ key, kind })),
        ).toEqual(
          fixture.schema.columns.map(({ key, kind }) => ({ key, kind })),
        );
        expect(parsed.capabilities).toEqual({
          ...DEFAULT_CAPABILITIES,
          ...fixture.capabilities,
        });
        expect(parsed.defaults).toEqual(fixture.defaults);
        expect(parsed.auth).toEqual(fixture.auth);

        // Every field the fixture declares, at any depth (column descriptions,
        // sheets, provenance, display colors, filter presets, chart, actions),
        // survives parsing as written. Defaults the parser fills in are extra
        // and allowed.
        const { version: _version, ...declared } = fixture;
        expect(parsed).toMatchObject(declared);
      },
    );

    it("together cover every auth scheme the schema defines", () => {
      const auth = schemaByVersion.get(version)!.$defs?.auth as
        | { oneOf?: { properties?: { type?: { const?: unknown } } }[] }
        | undefined;
      const schemes = (auth?.oneOf ?? []).map(
        (variant) => variant.properties?.type?.const,
      );
      const covered = files.map(
        (name) => (readFixture(version, name).auth as { type?: unknown })?.type,
      );
      expect(schemes.length).toBeGreaterThan(0);
      expect(covered).toEqual(expect.arrayContaining(schemes));
    });
  });
});

describe("older and newer endpoints", () => {
  const minimal = readFixture(versions[0]!, "minimal.json");

  it("reads a manifest with the legacy numeric version 1, which no schema accepts", () => {
    const legacy = { ...minimal, version: 1 };
    expect(compile(versions[0]!)(legacy)).toBe(false);
    const parsed = parseTableManifest(legacy);
    expect(parsed.version).toBe(TABLE_MANIFEST_VERSION);
    expect(parsed.primaryKey).toBe(minimal.primaryKey);
  });

  it("reads a newer patch version and ignores the fields it does not know", () => {
    const current = parseSemver(TABLE_MANIFEST_VERSION)!;
    const newer = `${current.major}.${current.minor}.${current.patch + 1}`;
    const warnings: string[] = [];
    const parsed = parseTableManifest(
      {
        ...minimal,
        version: newer,
        addedInNewerSpec: { anything: true },
        schema: {
          columns: minimal.schema.columns.map((column) => ({
            ...column,
            addedInNewerSpec: "ignored",
          })),
        },
      },
      { onWarning: (message) => warnings.push(message) },
    );

    expect(warnings).toEqual([]);
    expect(parsed.version).toBe(TABLE_MANIFEST_VERSION);
    expect(parsed).not.toHaveProperty("addedInNewerSpec");
    for (const column of parsed.schema.columns) {
      expect(column).not.toHaveProperty("addedInNewerSpec");
    }
    expect(parsed.schema.columns.map((column) => column.key)).toEqual(
      minimal.schema.columns.map((column) => column.key),
    );
  });
});
