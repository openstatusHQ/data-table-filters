import { describe, expect, it } from "vitest";
import { field } from "../../schema/field";
import { createSchemaSerializer, schemaToNuqsParsers } from "./parser-bridge";

describe("schemaToNuqsParsers", () => {
  it("creates parsers for all schema fields", () => {
    const schema = {
      path: field.string(),
      count: field.number(),
      active: field.boolean(),
    };
    const parsers = schemaToNuqsParsers(schema);
    expect(parsers.path).toBeDefined();
    expect(parsers.count).toBeDefined();
    expect(parsers.active).toBeDefined();
  });

  it("creates parser for timestamp field", () => {
    const schema = { date: field.timestamp() };
    const parsers = schemaToNuqsParsers(schema);
    expect(parsers.date).toBeDefined();
  });

  it("creates parser for stringLiteral field", () => {
    const schema = {
      level: field.stringLiteral(["error", "warn"] as const),
    };
    const parsers = schemaToNuqsParsers(schema);
    expect(parsers.level).toBeDefined();
  });

  it("creates parser for array field", () => {
    const schema = {
      levels: field.array(field.stringLiteral(["error", "warn"] as const)),
    };
    const parsers = schemaToNuqsParsers(schema);
    expect(parsers.levels).toBeDefined();
  });

  it("creates parser for sort field", () => {
    const schema = { sort: field.sort() };
    const parsers = schemaToNuqsParsers(schema);
    expect(parsers.sort).toBeDefined();
  });

  // Regression: `timing.dns.desc` parsed as column `timing`, ascending.
  it("parses and serializes a dotted sort key at the last dot", () => {
    const parsers = schemaToNuqsParsers({ sort: field.sort() });
    expect(parsers.sort.parse("timing.dns.desc")).toEqual({
      id: "timing.dns",
      desc: true,
    });
    expect(parsers.sort.serialize({ id: "timing.dns", desc: false })).toBe(
      "timing.dns.asc",
    );
  });

  it("handles empty schema", () => {
    const parsers = schemaToNuqsParsers({});
    expect(Object.keys(parsers)).toHaveLength(0);
  });
});

describe("createSchemaSerializer", () => {
  it("creates a serializer function", () => {
    const schema = {
      path: field.string(),
      level: field.array(field.stringLiteral(["error", "warn"] as const)),
    };
    const serialize = createSchemaSerializer(schema);
    expect(typeof serialize).toBe("function");
  });

  it("serializes state to URL search string", () => {
    const schema = {
      path: field.string(),
    };
    const serialize = createSchemaSerializer(schema);
    const result = serialize({ path: "test" });
    expect(result).toContain("path=test");
  });

  it("returns empty string for empty/null state", () => {
    const schema = {
      path: field.string(),
    };
    const serialize = createSchemaSerializer(schema);
    expect(serialize({ path: null })).toBe("");
    expect(serialize({})).toBe("");
  });

  it("skips empty arrays", () => {
    const schema = {
      levels: field.array(field.string()),
    };
    const serialize = createSchemaSerializer(schema);
    expect(serialize({ levels: [] })).toBe("");
  });
});

describe("fields with operators", () => {
  const plain = {
    host: field.string(),
    port: field.number(),
    level: field.array(field.stringLiteral(["error", "warn", "info"] as const)),
    status: field.array(field.number()).delimiter(","),
    latency: field.array(field.number()).delimiter("-"),
  };
  const withOps = {
    host: field.withOperators(plain.host, ["not", "is", "isNot"]),
    port: field.withOperators(plain.port, ["not", "gt", "gte", "lt", "lte"]),
    level: field.withOperators(plain.level, ["not"]),
    status: field.withOperators(plain.status, ["not"]),
    latency: field.withOperators(plain.latency, ["gt", "gte", "lt", "lte"]),
  };
  const native = schemaToNuqsParsers(plain) as Record<
    string,
    { parse: (v: string) => unknown; serialize: (v: never) => string }
  >;
  const parsers = schemaToNuqsParsers(withOps) as unknown as Record<
    string,
    {
      parse: (v: string) => unknown;
      serialize: (v: unknown) => string;
      eq: (a: unknown, b: unknown) => boolean;
    }
  >;

  it("a value without a prefix is parsed and written as the native parser does", () => {
    const samples: Record<string, [string, unknown][]> = {
      host: [
        ["api", "api"],
        ["a b", "a b"],
        ["x!y=z", "x!y=z"],
      ],
      port: [
        ["443", 443],
        ["abc", null],
      ],
      level: [
        ["error,warn", ["error", "warn"]],
        ["error", ["error"]],
      ],
      status: [["200,500", [200, 500]]],
      latency: [["100-500", [100, 500]]],
    };
    for (const [key, cases] of Object.entries(samples)) {
      for (const [encoded, value] of cases) {
        expect(parsers[key]!.parse(encoded), `${key} ${encoded}`).toEqual(
          native[key]!.parse(encoded),
        );
        expect(parsers[key]!.parse(encoded)).toEqual(value);
        if (value !== null) {
          expect(parsers[key]!.serialize(value)).toBe(
            native[key]!.serialize(value as never),
          );
          expect(parsers[key]!.serialize(value)).toBe(encoded);
        }
      }
    }
  });

  it.each([
    ["host", "!api", { operator: "not", value: "api" }],
    ["host", "=api.acme.com", { operator: "is", value: "api.acme.com" }],
    ["host", "!=api", { operator: "isNot", value: "api" }],
    ["port", "!443", { operator: "not", value: 443 }],
    ["port", ">=443", { operator: "gte", value: 443 }],
    ["level", "!error,warn", { operator: "not", value: ["error", "warn"] }],
    ["status", "!200,500", { operator: "not", value: [200, 500] }],
    ["latency", ">500", { operator: "gt", value: [500] }],
    ["latency", ">=500", { operator: "gte", value: [500] }],
    ["latency", "<500", { operator: "lt", value: [500] }],
    ["latency", "<=500", { operator: "lte", value: [500] }],
  ])("round-trips %s=%s", (key, encoded, value) => {
    expect(parsers[key]!.parse(encoded)).toEqual(value);
    expect(parsers[key]!.serialize(value)).toBe(encoded);
  });

  it("a comparison on a slider takes exactly one number", () => {
    const negative = { operator: "gte", value: [-5] };
    expect(parsers.latency!.parse(">=-5")).toEqual(negative);
    expect(parsers.latency!.serialize(negative)).toBe(">=-5");
    expect(parsers.latency!.parse(">=100-500")).toBeNull();
    expect(parsers.latency!.parse("100-500")).toEqual([100, 500]);
  });

  it("an operator the field does not allow, or with no value, is null", () => {
    expect(parsers.host!.parse(">5")).toBeNull();
    expect(parsers.level!.parse("=error")).toBeNull();
    expect(parsers.latency!.parse("!5")).toBeNull();
    expect(parsers.level!.parse("!")).toBeNull();
    expect(parsers.level!.parse("!nope")).toBeNull();
    expect(parsers.port!.parse(">abc")).toBeNull();
  });

  it("~ escapes a literal that starts like an operator", () => {
    expect(parsers.host!.serialize("!foo")).toBe("~!foo");
    expect(parsers.host!.parse("~!foo")).toBe("!foo");
    expect(parsers.host!.serialize("~x")).toBe("~~x");
    expect(parsers.host!.parse("~~x")).toBe("~x");
  });

  it("a field without operators reads the prefix as text, as it always did", () => {
    expect(native.host!.parse("!foo")).toBe("!foo");
    expect(native.host!.parse("~!foo")).toBe("~!foo");
    expect(native.host!.serialize("!foo" as never)).toBe("!foo");
  });

  it("compares operator values structurally", () => {
    const a = { operator: "not", value: ["error", "warn"] };
    expect(parsers.level!.eq(a, { ...a, value: [...a.value] })).toBe(true);
    expect(parsers.level!.eq(a, a.value)).toBe(false);
    expect(parsers.level!.eq(a, { operator: "not", value: ["error"] })).toBe(
      false,
    );
    expect(parsers.level!.eq(["error"], ["error"])).toBe(true);
  });

  it("the serializer writes the prefix into the query string", () => {
    const serialize = createSchemaSerializer(withOps);
    const query = serialize({
      level: { operator: "not", value: ["error", "warn"] },
      latency: { operator: "gte", value: [500] },
      host: "api",
    });
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({
      level: "!error,warn",
      latency: ">=500",
      host: "api",
    });
  });
});

describe("multiSort parser", () => {
  const parsers = schemaToNuqsParsers({ sort: field.multiSort() });
  const single = schemaToNuqsParsers({ sort: field.sort() });

  it("parses and serializes a list", () => {
    expect(parsers.sort.parse("latency.desc,timing.dns.asc")).toEqual([
      { id: "latency", desc: true },
      { id: "timing.dns", desc: false },
    ]);
    expect(
      parsers.sort.serialize([
        { id: "latency", desc: true },
        { id: "date", desc: false },
      ]),
    ).toBe("latency.desc,date.asc");
  });

  it("writes one sort exactly as the single parser does", () => {
    const sort = { id: "timing.dns", desc: true };
    expect(parsers.sort.serialize([sort])).toBe(single.sort.serialize(sort));
  });

  it("compares lists by content", () => {
    const a = parsers.sort.parse("a.desc,b.asc");
    const b = parsers.sort.parse("a.desc,b.asc");
    expect(a).not.toBe(b);
    expect(parsers.sort.eq(a!, b!)).toBe(true);
    expect(parsers.sort.eq(a!, parsers.sort.parse("b.asc,a.desc")!)).toBe(
      false,
    );
  });

  it("writes a single-sort URL unchanged through the serializer", () => {
    const multi = createSchemaSerializer({ sort: field.multiSort() });
    const one = createSchemaSerializer({ sort: field.sort() });
    expect(multi({ sort: [{ id: "latency", desc: true }] })).toBe(
      one({ sort: { id: "latency", desc: true } }),
    );
    expect(
      multi({
        sort: [
          { id: "latency", desc: true },
          { id: "date", desc: false },
        ],
      }),
      // This serializer goes through URLSearchParams, which escapes the comma
      // of every array it writes.
    ).toBe("?sort=latency.desc%2Cdate.asc");
  });
});
