# Table manifest spec

Each `table-manifest.v<version>.json` here is the JSON Schema for one version
of the table manifest spec, served at
`https://data-table.openstatus.dev/schema/table-manifest.v<version>.json`
(its `$id`). The spec version covers the manifest **and** the list endpoint's
wire contract (`packages/registry/src/lib/data-table/contract.ts`).

`<version>` is plain `MAJOR.MINOR.PATCH`: no leading zeros, no pre-release or
build suffix, and **at most 9 digits per component**. A manifest's `version`
comes from an untrusted endpoint and its components are compared as numbers,
so the cap keeps them exact integers; `parseSemver` rejects anything longer,
and so does the lock script.

**A published file is immutable.** Never edit one, not even a description or
whitespace. Endpoints and validators pin these URLs. Any change to the spec is
a new file with a new version. `manifest-versions.test.ts` enforces this with
a sha256 lock of each file's exact bytes
(`packages/registry/src/lib/table-schema/__fixtures__/manifest-spec/schema-lock.json`).
Line endings are pinned to LF by `.gitattributes`, and the files are formatted
by Prettier, so a file is formatted before it is locked.

## Publishing a new spec version

1. **Decide the bump.**

   | Change                                                                | `1.0.0` and later | `0.x` (now) |
   | --------------------------------------------------------------------- | ----------------- | ----------- |
   | Clarification only: wording, examples, nothing validates differently  | patch             | patch       |
   | Additive: a new optional field, a new enum member a client may ignore | minor             | patch       |
   | Breaking (see below)                                                  | major             | minor       |

   **Breaking** is anything a conforming endpoint or client of the old
   version could trip over: removing or renaming a field; making an optional
   field required; tightening validation (a lower limit, a narrower enum, a
   new pattern); changing a delimiter, a reserved query parameter, a filter
   encoding or the response shape; changing what a default or an absent field
   means. Dropping support for a published version is also breaking.

2. **Copy the latest schema file** to `table-manifest.v<new>.json`. Edit
   `$id`, `title` and `properties.version.const` to the new version, then make
   the spec change.
3. **Bump the code**: `TABLE_MANIFEST_VERSION` and `TABLE_MANIFEST_SCHEMA_URL`
   in `packages/registry/src/lib/table-schema/manifest.ts`. After a breaking
   bump, also add the new version's condition to `lowestManifestVersion` (see
   [below](#the-version-a-manifest-carries)).
4. **Migrate older shapes**: when the shape changed (a breaking change), add
   a step in `parseTableManifest` that brings the older versions forward, so
   every published version within the current major is still read.
5. **Add frozen fixtures**: `packages/registry/src/lib/table-schema/__fixtures__/manifest-spec/v<new>/`
   with at least `minimal.json` (required fields only) and `full.json` (every
   optional field). Build them once with `createTableManifest` in a scratch
   script, set `version` to the new version where it stamped an older one,
   check them by hand, and commit the JSON. Never edit an older
   version's fixtures: they are what proves old endpoints are still read.
6. **Lock the new file**, after formatting it:

   ```bash
   pnpm format
   pnpm --filter @dtf/registry spec:lock <new>
   ```

   The script never changes an existing entry, and has no option to. If you
   must change the schema file of a version that has **not been released
   yet**, re-format it and edit its hash in `schema-lock.json` by hand (the
   failing lock test prints the new hash as `Received`), so the change shows
   up in review. For a released version, publish a new version instead.

7. **Update the rest**: the Python reference server
   (`examples/manifest-server-python`, its `version` and tests), the
   "Manifest spec" section of `apps/web/src/content/docs/15-headless.mdx`,
   the schema link in `06-data-layer.mdx`, and the wire contract test
   (`packages/registry/src/lib/data-table/wire-contract.test.ts`) if the wire
   contract changed.
8. **Check**:

   ```bash
   DATABASE_URL= pnpm turbo test
   pnpm --filter @dtf/registry conformance <manifest-url>
   ```

## The version a manifest carries

`createTableManifest` stamps the **lowest published version that can express
the manifest**, not `TABLE_MANIFEST_VERSION`. `lowestManifestVersion` in
`manifest.ts` is the rule:

| The manifest declares                      | `version` |
| ------------------------------------------ | --------- |
| Neither of the two below                   | `0.0.1`   |
| A non-empty `capabilities.filterOperators` | `0.1.0`   |
| `capabilities.multiSort: true`             | `0.1.0`   |

An endpoint is upgraded independently of its clients, and while the major is
`0` a client refuses a newer minor. If every manifest said `0.1.0`, updating
the package on an endpoint would blank every installed `0.0.x` table, for a
manifest that uses nothing `0.1.0` added. With this rule an endpoint only
moves to `0.1.0` when it starts declaring one of those capabilities, which is
the point at which its clients have to be updated first.

When a breaking version adds something a manifest can declare, add that
condition to `lowestManifestVersion` and a row to this table. A hand-written
manifest follows the same rule: send the lowest version that has every field
you use.
