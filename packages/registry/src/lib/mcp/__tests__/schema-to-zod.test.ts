import { field } from "@dtf/registry/lib/store/schema";
import { describe, expect, it } from "vitest";
import { schemaToZod } from "../schema-to-zod";

describe("schemaToZod", () => {
  it("converts string field to optional z.string()", () => {
    const schema = { host: field.string() };
    const zod = schemaToZod(schema);
    expect(zod.shape.host).toBeDefined();
    expect(zod.parse({ host: "example.com" })).toEqual({ host: "example.com" });
    expect(zod.parse({})).toEqual({});
  });

  it("converts number field to optional z.number()", () => {
    const schema = { latency: field.number() };
    const zod = schemaToZod(schema);
    expect(zod.parse({ latency: 42 })).toEqual({ latency: 42 });
    expect(zod.parse({})).toEqual({});
  });

  it("converts boolean field to optional z.boolean()", () => {
    const schema = { live: field.boolean() };
    const zod = schemaToZod(schema);
    expect(zod.parse({ live: true })).toEqual({ live: true });
    expect(zod.parse({})).toEqual({});
  });

  it("converts timestamp field to optional z.number() with description", () => {
    const schema = { date: field.timestamp() };
    const zod = schemaToZod(schema);
    expect(zod.parse({ date: 1700000000000 })).toEqual({ date: 1700000000000 });
    expect(zod.parse({})).toEqual({});
    // Should have description
    expect(zod.shape.date.description).toBe("Unix ms");
  });

  it("converts stringLiteral field to optional z.enum()", () => {
    const LEVELS = ["error", "warn", "info"] as const;
    const schema = { level: field.stringLiteral(LEVELS) };
    const zod = schemaToZod(schema);
    expect(zod.parse({ level: "error" })).toEqual({ level: "error" });
    expect(zod.parse({})).toEqual({});
    // Invalid value should fail
    expect(() => zod.parse({ level: "invalid" })).toThrow();
  });

  it("converts array of stringLiteral to optional z.array(z.enum())", () => {
    const REGIONS = ["ams", "fra", "gru"] as const;
    const schema = { regions: field.array(field.stringLiteral(REGIONS)) };
    const zod = schemaToZod(schema);
    expect(zod.parse({ regions: ["ams", "fra"] })).toEqual({
      regions: ["ams", "fra"],
    });
    expect(zod.parse({})).toEqual({});
    expect(() => zod.parse({ regions: ["invalid"] })).toThrow();
  });

  it("converts array of number to optional z.array(z.number())", () => {
    const schema = { latency: field.array(field.number()) };
    const zod = schemaToZod(schema);
    expect(zod.parse({ latency: [100, 500] })).toEqual({
      latency: [100, 500],
    });
    expect(zod.parse({})).toEqual({});
  });

  it("converts array of timestamp to optional z.array(z.number())", () => {
    const schema = { date: field.array(field.timestamp()) };
    const zod = schemaToZod(schema);
    const ts1 = 1700000000000;
    const ts2 = 1700100000000;
    expect(zod.parse({ date: [ts1, ts2] })).toEqual({ date: [ts1, ts2] });
  });

  it("handles multi-field schema", () => {
    const LEVELS = ["error", "warn"] as const;
    const schema = {
      level: field.array(field.stringLiteral(LEVELS)),
      host: field.string(),
      latency: field.array(field.number()).delimiter("-"),
    };
    const zod = schemaToZod(schema);
    const result = zod.parse({
      level: ["error"],
      host: "api.example.com",
      latency: [100, 500],
    });
    expect(result).toEqual({
      level: ["error"],
      host: "api.example.com",
      latency: [100, 500],
    });
  });

  describe("a multiSort field", () => {
    const zod = schemaToZod({ sort: field.multiSort() });
    const sort = [
      { id: "latency", desc: true },
      { id: "date", desc: false },
    ];

    it("takes a list of { id, desc }, and is optional", () => {
      expect(zod.parse({ sort })).toEqual({ sort });
      expect(zod.parse({})).toEqual({});
    });

    // What the tool took before the table sorted by several columns.
    it("takes one sort bare, and hands it on as a list of one", () => {
      expect(zod.parse({ sort: sort[0] })).toEqual({ sort: [sort[0]] });
    });

    it("refuses an empty list and anything that is not a sort", () => {
      expect(zod.safeParse({ sort: [] }).success).toBe(false);
      expect(zod.safeParse({ sort: "latency.desc" }).success).toBe(false);
      expect(zod.safeParse({ sort: [{ id: "latency" }] }).success).toBe(false);
    });

    it("says what it takes", () => {
      expect(zod.shape.sort.description).toMatch(/or a list of them/);
    });
  });

  it("converts sort field to optional z.object({ id, desc })", () => {
    const schema = { sort: field.sort() };
    const zod = schemaToZod(schema);
    expect(zod.parse({ sort: { id: "latency", desc: true } })).toEqual({
      sort: { id: "latency", desc: true },
    });
    expect(zod.parse({})).toEqual({});
  });

  it("returns empty object for empty schema", () => {
    const zod = schemaToZod({});
    expect(zod.parse({})).toEqual({});
  });
});

describe("schemaToZod — fields with operators", () => {
  const plain = {
    host: field.string(),
    level: field.array(field.stringLiteral(["error", "warn"] as const)),
    latency: field.array(field.number()).delimiter("-"),
    date: field.array(field.timestamp()).delimiter("-"),
  };
  const zod = schemaToZod({
    host: field.withOperators(plain.host, ["not", "is", "isNot"]),
    level: field.withOperators(plain.level, ["not"]),
    latency: field.withOperators(plain.latency, ["gt", "gte", "lt", "lte"]),
    date: plain.date,
  });

  it("still takes every plain value the field took", () => {
    const input = {
      host: "api",
      level: ["error", "warn"],
      latency: [100, 500],
      date: [1700000000000, 1700003600000],
    };
    expect(zod.parse(input)).toEqual(schemaToZod(plain).parse(input));
    expect(zod.parse({})).toEqual({});
  });

  it("takes the value under one of the field's operators", () => {
    const input = {
      host: { operator: "isNot", value: "api" },
      level: { operator: "not", value: ["error"] },
      latency: { operator: "gte", value: [500] },
    };
    expect(zod.parse(input)).toEqual(input);
  });

  describe("a comparison on a slider", () => {
    it("takes exactly one number, bare or as a list of one", () => {
      for (const value of [500, [500]]) {
        expect(zod.parse({ latency: { operator: "gte", value } })).toEqual({
          latency: { operator: "gte", value: [500] },
        });
      }
    });

    it("refuses a range, an empty list and a non-number", () => {
      for (const value of [[100, 500], [], "500", ["500"], null]) {
        expect(
          zod.safeParse({ latency: { operator: "lt", value } }).success,
        ).toBe(false);
      }
    });

    it("tells the agent so", () => {
      expect(zod.shape.latency.description).toBe(
        'A [min, max] range, or one number under gt, gte, lt, lte: { operator: "gt", value: 500 }',
      );
    });

    it("leaves a number input under a comparison a bare number", () => {
      const input = schemaToZod({
        size: field.withOperators(field.number(), ["not", "gt"]),
      });
      expect(input.parse({ size: { operator: "gt", value: 5 } })).toEqual({
        size: { operator: "gt", value: 5 },
      });
      expect(
        input.safeParse({ size: { operator: "gt", value: [5] } }).success,
      ).toBe(false);
    });
  });

  it("rejects an operator the field does not take, or a wrong value under it", () => {
    expect(
      zod.safeParse({ level: { operator: "gt", value: ["error"] } }).success,
    ).toBe(false);
    expect(
      zod.safeParse({ level: { operator: "not", value: ["nope"] } }).success,
    ).toBe(false);
    expect(zod.safeParse({ host: { operator: "not", value: 5 } }).success).toBe(
      false,
    );
    expect(
      zod.safeParse({ date: { operator: "gt", value: [1700000000000] } })
        .success,
    ).toBe(false);
  });

  it("leaves a field without operators exactly as it was", () => {
    expect(
      schemaToZod(plain).safeParse({ host: { operator: "not", value: "a" } })
        .success,
    ).toBe(false);
  });

  describe("messages for a refused value", () => {
    const message = (zod: ReturnType<typeof schemaToZod>, input: unknown) =>
      zod.safeParse(input).error?.issues[0]?.message;

    it("names the values an enum takes", () => {
      const zod = schemaToZod({ env: field.stringLiteral(["a", "b"]) });
      expect(message(zod, { env: "z" })).toBe("Allowed values: a, b");
    });

    it("names the values a list of enums takes", () => {
      const zod = schemaToZod({
        level: field.array(field.stringLiteral(["a", "b"])),
      });
      expect(message(zod, { level: ["z"] })).toBe("Allowed values: a, b");
    });

    // With operators the field is a union, which answers "Invalid input"
    // unless it is told what to say. A bare value is the likely mistake on
    // a list column, so the message says a list is expected.
    it("says a list is expected on a list column with operators", () => {
      const zod = schemaToZod({
        level: field.withOperators(
          field.array(field.stringLiteral(["a", "b"])),
          ["not"],
        ),
      });
      expect(message(zod, { level: "a" })).toBe("Expected a list of: a, b");
      expect(message(zod, { level: ["z"] })).toBe("Expected a list of: a, b");
    });

    it("names the sortable columns, for one sort and for a list", () => {
      const one = schemaToZod(
        { sort: field.sort() },
        { sortable: ["latency", "date"] },
      );
      expect(message(one, { sort: { id: "nope", desc: true } })).toBe(
        "Sortable columns: latency, date",
      );
      const many = schemaToZod(
        { sort: field.multiSort() },
        { sortable: ["latency", "date"] },
      );
      expect(message(many, { sort: [{ id: "nope", desc: true }] })).toBe(
        "Sortable columns: latency, date",
      );
      expect(many.parse({ sort: { id: "date", desc: false } }).sort).toEqual([
        { id: "date", desc: false },
      ]);
    });

    it("takes any sort column without a sortable list", () => {
      const zod = schemaToZod({ sort: field.sort() });
      expect(zod.safeParse({ sort: { id: "x", desc: true } }).success).toBe(
        true,
      );
    });
  });
});
