import {
  ARRAY_DELIMITER,
  RANGE_DELIMITER,
  SLIDER_DELIMITER,
} from "@dtf/registry/lib/delimiters";
import type { OperatorValue } from "@dtf/registry/lib/delimiters";
import { field } from "@dtf/registry/lib/store/schema";
import { describe, expect, expectTypeOf, it } from "vitest";
import { col } from "../col";
import type { TableSchemaDefinition } from "../types";
import { generateFilterSchema } from "./filter-schema";

// ── generateFilterSchema ─────────────────────────────────────────────────────

describe("generateFilterSchema", () => {
  it("returns empty schema for empty definition", () => {
    const result = generateFilterSchema({});
    expect(Object.keys(result.definition)).toHaveLength(0);
  });

  it("excludes non-filterable columns", () => {
    const schema: TableSchemaDefinition = {
      id: col.string().label("ID").notFilterable(),
      name: col.string().label("Name").filterable("input"),
    };
    const result = generateFilterSchema(schema);
    expect(result.definition.id).toBeUndefined();
    expect(result.definition.name).toBeDefined();
  });

  it("string + input → field.string()", () => {
    const schema: TableSchemaDefinition = {
      path: col.string().label("Path").filterable("input"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.path;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("string");
  });

  it("number + input → field.number()", () => {
    const schema: TableSchemaDefinition = {
      count: col.number().label("Count").filterable("input"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.count;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("number");
  });

  it("number + slider → field.array(field.number()) with SLIDER_DELIMITER", () => {
    const schema: TableSchemaDefinition = {
      latency: col
        .number()
        .label("Latency")
        .filterable("slider", { min: 0, max: 5000 }),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.latency;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
    expect(field._config.delimiter).toBe(SLIDER_DELIMITER);
  });

  it("number + checkbox → field.array(field.number()) with ARRAY_DELIMITER", () => {
    const schema: TableSchemaDefinition = {
      status: col
        .number()
        .label("Status")
        .filterable("checkbox", {
          options: [{ label: "200", value: 200 }],
        }),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.status;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
    expect(field._config.delimiter).toBe(ARRAY_DELIMITER);
  });

  it("boolean + checkbox → field.array(field.boolean()) with ARRAY_DELIMITER", () => {
    const schema: TableSchemaDefinition = {
      active: col.boolean().label("Active"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.active;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
    expect(field._config.delimiter).toBe(ARRAY_DELIMITER);
  });

  it("timestamp + timerange → field.array(field.timestamp()) with RANGE_DELIMITER", () => {
    const schema: TableSchemaDefinition = {
      date: col.timestamp().label("Date").filterable("timerange"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.date;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
    expect(field._config.delimiter).toBe(RANGE_DELIMITER);
  });

  it("enum + checkbox → field.array(field.stringLiteral(values))", () => {
    const LEVELS = ["error", "warn", "info"] as const;
    const schema: TableSchemaDefinition = {
      level: col.enum(LEVELS).label("Level").filterable("checkbox"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.level;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
  });

  it("array(enum) + checkbox → field.array(field.stringLiteral(values))", () => {
    const REGIONS = ["us-east", "us-west"] as const;
    const schema: TableSchemaDefinition = {
      regions: col
        .array(col.enum(REGIONS))
        .label("Regions")
        .filterable("checkbox"),
    };
    const result = generateFilterSchema(schema);
    const field = result.definition.regions;
    expect(field).toBeDefined();
    expect(field._config.type).toBe("array");
  });

  it("returns a valid createSchema result with definition property", () => {
    const LEVELS = ["error", "warn"] as const;
    const schema: TableSchemaDefinition = {
      level: col.enum(LEVELS).label("Level").filterable("checkbox"),
      path: col.string().label("Path").filterable("input"),
      latency: col
        .number()
        .label("Latency")
        .filterable("slider", { min: 0, max: 100 }),
    };
    const result = generateFilterSchema(schema);
    expect(result).toHaveProperty("definition");
    expect(Object.keys(result.definition)).toEqual([
      "level",
      "path",
      "latency",
    ]);
  });

  it("handles a comprehensive schema with all filter types", () => {
    const LEVELS = ["error", "warn", "info"] as const;
    const schema: TableSchemaDefinition = {
      level: col.enum(LEVELS).label("Level").filterable("checkbox"),
      path: col.string().label("Path").filterable("input"),
      latency: col
        .number()
        .label("Latency")
        .filterable("slider", { min: 0, max: 5000 }),
      status: col
        .number()
        .label("Status")
        .filterable("checkbox", {
          options: [{ label: "200", value: 200 }],
        }),
      date: col.timestamp().label("Date").filterable("timerange"),
      active: col.boolean().label("Active"),
      host: col.string().label("Host").notFilterable(),
    };
    const result = generateFilterSchema(schema);
    // host is not filterable → excluded
    expect(Object.keys(result.definition)).toEqual([
      "level",
      "path",
      "latency",
      "status",
      "date",
      "active",
    ]);
  });
});

// ── operators ────────────────────────────────────────────────────────────────

describe("generateFilterSchema — operators", () => {
  const schema = {
    host: col.string().label("Host").filterable("input"),
    port: col.number().label("Port").filterable("input"),
    latency: col
      .number()
      .label("Latency")
      .filterable("slider", { min: 0, max: 5000 }),
    status: col
      .number()
      .label("Status")
      .filterable("checkbox", { options: [{ label: "200", value: 200 }] }),
    level: col.enum(["error", "warn"] as const).label("Level"),
    regions: col
      .array(col.enum(["ams", "fra"] as const))
      .label("Regions")
      .filterable("checkbox"),
    date: col.timestamp().label("Date").filterable("timerange"),
  };

  const samples: Record<keyof typeof schema, string[]> = {
    host: ["api", "!foo", "=foo", ">1", "~x", "a b"],
    port: ["443", "!443", ">5", "abc"],
    latency: ["100-500", "500", ">500", "!5"],
    status: ["200,500", "!200"],
    level: ["error,warn", "!error", "nope"],
    regions: ["ams", "!ams"],
    date: ["1700000000000-1700003600000", ">1700000000000"],
  };

  it("without the option every field parses and serializes as before", () => {
    const before = generateFilterSchema(schema).definition;
    for (const result of [
      generateFilterSchema(schema, {}).definition,
      generateFilterSchema(schema, {}, {}).definition,
      generateFilterSchema(schema, {}, { operators: [] }).definition,
    ]) {
      for (const [key, inputs] of Object.entries(samples)) {
        const k = key as keyof typeof schema;
        expect(result[k]._config.operators).toBeUndefined();
        for (const input of inputs) {
          const parsed = before[k]._config.parse(input);
          expect(result[k]._config.parse(input)).toEqual(parsed);
          if (parsed !== null) {
            expect(result[k]._config.serialize(parsed as never)).toBe(
              before[k]._config.serialize(parsed as never),
            );
          }
        }
      }
    }
  });

  it("gives each field the operators its filter type takes", () => {
    const { definition } = generateFilterSchema(
      schema,
      {},
      { operators: ["not", "is", "isNot", "gt", "gte", "lt", "lte"] },
    );
    expect(definition.host._config.operators).toEqual(["not", "is", "isNot"]);
    expect(definition.port._config.operators).toEqual([
      "not",
      "gt",
      "gte",
      "lt",
      "lte",
    ]);
    expect(definition.latency._config.operators).toEqual([
      "gt",
      "gte",
      "lt",
      "lte",
    ]);
    expect(definition.status._config.operators).toEqual(["not"]);
    expect(definition.level._config.operators).toEqual(["not"]);
    expect(definition.regions._config.operators).toEqual(["not"]);
    expect(definition.date._config.operators).toBeUndefined();
  });

  it("only enables the operators that were asked for", () => {
    const { definition } = generateFilterSchema(
      schema,
      {},
      { operators: ["not"] },
    );
    expect(definition.host._config.operators).toEqual(["not"]);
    expect(definition.latency._config.operators).toBeUndefined();
    // not enabled anywhere on this field: read as before
    expect(definition.latency._config.parse(">500")).toEqual(
      generateFilterSchema(schema).definition.latency._config.parse(">500"),
    );
    // enabled on the field, but not this one: not a value
    expect(definition.host._config.parse("=foo")).toBeNull();
  });

  it("parses the operator grammar", () => {
    const { definition } = generateFilterSchema(
      schema,
      {},
      { operators: ["not", "is", "isNot", "gt", "gte", "lt", "lte"] },
    );
    expect(definition.level._config.parse("!error,warn")).toEqual({
      operator: "not",
      value: ["error", "warn"],
    });
    expect(definition.status._config.parse("!200")).toEqual({
      operator: "not",
      value: [200],
    });
    expect(definition.host._config.parse("=api.acme.com")).toEqual({
      operator: "is",
      value: "api.acme.com",
    });
    expect(definition.latency._config.parse(">=500")).toEqual({
      operator: "gte",
      value: [500],
    });
    expect(definition.latency._config.parse("100-500")).toEqual([100, 500]);
    expect(definition.port._config.parse("<80")).toEqual({
      operator: "lt",
      value: 80,
    });
  });

  it("keeps the extra fields and their types", () => {
    const result = generateFilterSchema(
      schema,
      { sort: field.sort() },
      { operators: ["not"] },
    );
    expect(result.definition.sort._config.type).toBe("sort");
    expectTypeOf(result._type.host).toEqualTypeOf<
      string | null | OperatorValue<string>
    >();
    expectTypeOf(result._type.date).toEqualTypeOf<(Date | null)[]>();
    expectTypeOf(generateFilterSchema(schema)._type.host).toEqualTypeOf<
      string | null
    >();
  });
});
