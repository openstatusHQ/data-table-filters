import { readFileSync } from "node:fs";
import { tableSchema as infiniteSchema } from "@dtf/registry/examples/infinite/table-schema";
import { FILTER_OPERATORS } from "@dtf/registry/lib/delimiters";
import Ajv2020 from "ajv/dist/2020";
import { describe, expect, it } from "vitest";
import { col, createTableSchema } from "./index";
import { inferSchemaFromJSON } from "./infer";
import {
  createTableManifest,
  MANIFEST_LIMITS,
  parseTableManifest,
  TABLE_MANIFEST_SCHEMA_URL,
  TABLE_MANIFEST_VERSION,
  TableManifestError,
  type TableManifest,
} from "./manifest";

/**
 * Pins the published JSON Schema to the parser.
 *
 * The schema is the spec a Go or Python endpoint implements; `parseTableManifest`
 * is what the client actually runs. Two descriptions of one format drift unless
 * something fails when they do, so every manifest `createTableManifest` emits
 * must validate, and the manifests the parser refuses must be refused by the
 * schema too.
 *
 * The schema lives in the docs site's `public/` so it is served at its `$id`.
 * This pins the CURRENT version's file, plus 0.0.1 for the manifests
 * `createTableManifest` still stamps with it (`lowestManifestVersion`);
 * `manifest-versions.test.ts` covers every published version, their
 * immutability and their frozen fixtures.
 */
type JsonSchemaFile = {
  $id: string;
  properties: { version: { const: string } };
};

function compileSchema(version: string) {
  const path = new URL(
    `../../../../../apps/web/public/schema/table-manifest.v${version}.json`,
    import.meta.url,
  );
  const schema = JSON.parse(readFileSync(path, "utf8")) as JsonSchemaFile;
  const ajv = new Ajv2020({ allErrors: true, allowUnionTypes: true });
  return { schema, validate: ajv.compile(schema) };
}

const { schema: jsonSchema, validate } = compileSchema(TABLE_MANIFEST_VERSION);
const validators: Record<string, typeof validate> = {
  [TABLE_MANIFEST_VERSION]: validate,
  "0.0.1": compileSchema("0.0.1").validate,
};

/** Valid against the schema of the version the manifest says it is. */
function expectValid(manifest: unknown) {
  const { version } = manifest as { version: string };
  const validateVersion = validators[version];
  expect(validateVersion, `no schema for version ${version}`).toBeDefined();
  const ok = validateVersion!(manifest);
  expect(validateVersion!.errors ?? []).toEqual([]);
  expect(ok).toBe(true);
}

/** Every column kind, filter type, display type and descriptor field. */
const kitchenSink = createTableSchema({
  id: col.string().label("ID").description("Primary key").notFilterable(),
  level: col.presets
    .logLevel(["error", "warn", "info"] as const)
    .display("level-indicator")
    .hideHeader()
    .defaultOpen(),
  date: col.presets.timestamp().label("Date").sortable().minSize(200).sheet(),
  status: col.presets.httpStatus().label("Status").size(60),
  latency: col
    .number()
    .label("Latency")
    .display("bar", { min: 0, max: 5000, unit: "ms" })
    .filterable("slider", { min: 0, max: 5000, unit: "ms" })
    .resizable()
    .size(110),
  score: col.number().label("Score").display("heatmap", { min: 0, max: 100 }),
  ok: col.boolean().label("OK").filterable("checkbox"),
  tags: col.array(col.enum(["a", "b"] as const)).label("Tags"),
  names: col.array(col.string()).label("Names"),
  headers: col.record().label("Headers").sheetOnly(),
  message: col.string().optional().label("Message").commandDisabled(),
  host: col
    .string()
    .label("Host")
    .display("code", { colorMap: { "example.com": "#f00" } })
    .filterable("input")
    .hidden()
    .sheet({ label: "Hostname", skeletonClassName: "w-24" }),
});

const fixtures: Record<string, TableManifest> = {
  "a minimal manifest": createTableManifest({
    schema: createTableSchema({ uuid: col.string().label("ID") }),
    primaryKey: "uuid",
  }),
  "the infinite example's logs schema, fully declared": createTableManifest({
    schema: infiniteSchema,
    primaryKey: "uuid",
    rowLabel: "{method} {pathname}",
    capabilities: {
      facets: true,
      facetedColumns: ["level", "status"],
      totalRowCount: true,
      filterRowCount: true,
      chart: true,
      backwardPagination: true,
      actions: true,
    },
    chart: {
      columnKey: "date",
      series: [
        { key: "success", label: "Success", color: "var(--color-success)" },
        { key: "error" },
      ],
      intervalMs: 60_000,
    },
    actions: [
      {
        id: "replay",
        label: "Replay",
        scope: ["row", "bulk"],
        href: "/api/actions/replay",
        maxIds: 100,
      },
      {
        id: "delete",
        label: "Delete",
        scope: ["filter"],
        variant: "destructive",
        confirm: "Delete {count} {log|logs}?",
        href: "https://api.example.com/actions/delete",
      },
    ],
    defaults: {
      sort: { id: "date", desc: true },
      size: 40,
      columnVisibility: { pathname: false },
    },
    auth: { type: "bearer" },
  }),
  "every column kind": createTableManifest({
    schema: kitchenSink,
    primaryKey: "id",
    auth: { type: "apiKey", header: "X-Api-Key" },
  }),
  // Stamped 0.0.1, so the frozen 0.0.1 schema has to take the two fields it
  // does not know.
  "an empty operator list and multiSort off": createTableManifest({
    schema: createTableSchema({ uuid: col.string().label("ID") }),
    primaryKey: "uuid",
    capabilities: { filterOperators: [], multiSort: false },
  }),
  "every column kind, with every operator and a sort list": createTableManifest(
    {
      schema: kitchenSink,
      primaryKey: "id",
      capabilities: { filterOperators: FILTER_OPERATORS, multiSort: true },
    },
  ),
  "an inferred schema": createTableManifest({
    schema: inferSchemaFromJSON([
      {
        id: "o-1",
        product: "Lamp",
        price: 19.5,
        shipped: true,
        createdAt: "2026-01-01T00:00:00.000Z",
        tags: ["home"],
      },
    ]),
    primaryKey: "id",
    auth: { type: "none" },
  }),
};

describe("table manifest JSON Schema", () => {
  it("is published at the URL the code names", () => {
    expect(jsonSchema.$id).toBe(TABLE_MANIFEST_SCHEMA_URL);
    expect(TABLE_MANIFEST_SCHEMA_URL).toContain(
      `table-manifest.v${TABLE_MANIFEST_VERSION}.json`,
    );
    expect(jsonSchema.properties.version.const).toBe(TABLE_MANIFEST_VERSION);
  });

  it.each(Object.entries(fixtures))(
    "accepts %s, and so does the parser",
    (_name, manifest) => {
      const wire = JSON.parse(JSON.stringify(manifest)) as unknown;
      expectValid(wire);
      const warnings: string[] = [];
      const parsed = parseTableManifest(wire, {
        actionValidation: { selfOrigin: "https://api.example.com" },
        onWarning: (message) => warnings.push(message),
      });
      expect(warnings).toEqual([]);
      // Nothing is read that was not declared. (An empty operator list and
      // `multiSort: false` declare nothing, and are not read from 0.0.1.)
      expect(manifest.capabilities).toMatchObject(parsed.capabilities);
      // What the parser hands back is itself a conforming manifest, of the
      // current version.
      expect(parsed.version).toBe(TABLE_MANIFEST_VERSION);
      expectValid(JSON.parse(JSON.stringify(parsed)));
    },
  );

  it("covers both versions createTableManifest stamps", () => {
    expect(
      new Set(Object.values(fixtures).map((manifest) => manifest.version)),
    ).toEqual(new Set(["0.0.1", TABLE_MANIFEST_VERSION]));
  });

  it("the operator names in the schema are the ones the code knows", () => {
    const { $defs } = jsonSchema as unknown as {
      $defs: {
        capabilities: {
          properties: { filterOperators: { items: { enum: string[] } } };
        };
      };
    };
    expect($defs.capabilities.properties.filterOperators.items.enum).toEqual(
      FILTER_OPERATORS,
    );
  });

  it("accepts a manifest written by hand with only the required fields", () => {
    const manifest = {
      version: TABLE_MANIFEST_VERSION,
      schema: { columns: [{ key: "id", kind: "string", label: "ID" }] },
      primaryKey: "id",
    };
    expectValid(manifest);
    expect(parseTableManifest(manifest).primaryKey).toBe("id");
  });

  it("allows unknown fields, which clients must ignore", () => {
    const manifest = {
      ...fixtures["a minimal manifest"],
      addedLater: { anything: true },
    };
    expectValid(manifest);
    expect(() => parseTableManifest(manifest)).not.toThrow();
  });

  // Pinned to the current version: as a 0.0.1 manifest every case below
  // would be refused by the current schema for its version alone.
  const base = {
    ...fixtures["a minimal manifest"]!,
    version: TABLE_MANIFEST_VERSION,
  };
  const column = { key: "id", kind: "string", label: "ID" };

  // Manifests the parser throws on. The schema must reject each one too.
  const rejectedByBoth: Record<string, unknown> = {
    "a non-object": "manifest",
    "an unknown version": { ...base, version: 2 },
    "a missing schema": { version: TABLE_MANIFEST_VERSION, primaryKey: "uuid" },
    "a schema without columns": {
      ...base,
      schema: { version: 1, columns: [] },
    },
    "an unknown schema version": {
      ...base,
      schema: { ...base.schema, version: 99 },
    },
    "too many columns": {
      ...base,
      schema: {
        version: 1,
        columns: Array.from(
          { length: MANIFEST_LIMITS.maxColumns + 1 },
          (_, i) => ({ ...column, key: `c${i}` }),
        ),
      },
      primaryKey: "c0",
    },
    "a missing primaryKey": {
      version: TABLE_MANIFEST_VERSION,
      schema: base.schema,
    },
    "a non-string primaryKey": { ...base, primaryKey: 1 },
    "only a column with a reserved key": {
      ...base,
      schema: { version: 1, columns: [{ ...column, key: "__proto__" }] },
      primaryKey: "__proto__",
    },
    "only a column with an empty label": {
      ...base,
      schema: { version: 1, columns: [{ ...column, label: "" }] },
      primaryKey: "id",
    },
  };

  it("starts the rejected cases from a manifest that is valid", () => {
    expectValid(base);
  });

  it.each(Object.entries(rejectedByBoth))("rejects %s", (_name, manifest) => {
    expect(validate(manifest)).toBe(false);
    expect(() => parseTableManifest(manifest)).toThrow(TableManifestError);
  });

  // Fields the parser normalizes, repairs or drops rather than throwing on: the
  // schema says what a conforming endpoint sends, the parser what a client
  // survives. A missing or legacy `version` is the normalizing kind — the
  // schema keeps `version` required, and the parser reads it as the current
  // version.
  const rejectedBySchemaRepairedByParser: Record<string, unknown> = {
    "an unknown auth type": { ...base, auth: { type: "oauth2" } },
    "an apiKey auth with no header": { ...base, auth: { type: "apiKey" } },
    "an apiKey auth with an invalid header": {
      ...base,
      auth: { type: "apiKey", header: "X Api Key" },
    },
    "an over-long apiKey header": {
      ...base,
      auth: {
        type: "apiKey",
        header: "x".repeat(MANIFEST_LIMITS.maxHeaderNameLength + 1),
      },
    },
    "a chart with no series": {
      ...base,
      chart: { columnKey: "uuid", series: [] },
    },
    "an action with a protocol-relative href": {
      ...base,
      actions: [
        { id: "x", label: "X", scope: ["row"], href: "//evil.example.com" },
      ],
    },
    "a non-integer default size": { ...base, defaults: { size: 1.5 } },
    "an unknown filter operator": {
      ...base,
      capabilities: { filterOperators: ["not", "regex"] },
    },
    "a filter operator named twice": {
      ...base,
      capabilities: { filterOperators: ["not", "gte", "not"] },
    },
    "filter operators that are not a list": {
      ...base,
      capabilities: { filterOperators: "not" },
    },
    "a multiSort that is not a boolean": {
      ...base,
      capabilities: { multiSort: "yes" },
    },
    "the legacy numeric version 1": { ...base, version: 1 },
    "a manifest with no version": Object.fromEntries(
      Object.entries(base).filter(([key]) => key !== "version"),
    ),
    "an enum column without enumValues": {
      ...base,
      schema: {
        version: 1,
        columns: [{ key: "uuid", kind: "enum", label: "U" }],
      },
    },
    "an array column without arrayItem": {
      ...base,
      schema: {
        version: 1,
        columns: [{ key: "uuid", kind: "array", label: "U" }],
      },
    },
  };

  it.each(Object.entries(rejectedBySchemaRepairedByParser))(
    "rejects %s, which the parser normalizes, repairs or drops",
    (_name, manifest) => {
      expect(validate(manifest)).toBe(false);
      const parsed = parseTableManifest(manifest);
      // Whatever survives the parser conforms.
      expectValid(JSON.parse(JSON.stringify(parsed)));
    },
  );
});
