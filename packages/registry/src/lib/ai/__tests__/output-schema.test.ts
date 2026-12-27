import { resolveColumn } from "@dtf/registry/lib/table-schema";
import { describe, expect, it } from "vitest";
import { aiOperatorsFor, generateAIOutputSchema } from "../output-schema";
import { parseAIResponse } from "../parse-response";
import { testSchema } from "./test-schema";

describe("generateAIOutputSchema", () => {
  const schema = generateAIOutputSchema(testSchema.definition);

  it("returns a zod object schema", () => {
    expect(schema).toBeDefined();
    // Should parse an empty object (all fields optional)
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("includes all filterable fields including commandDisabled", () => {
    const result = schema.safeParse({
      level: ["info", "error"],
      host: "example.com",
      latency: [100, 500],
      regions: ["ams", "fra"],
      status: 200,
      date: ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"],
    });
    expect(result.success).toBe(true);
  });

  it("validates timerange tuple for commandDisabled date field", () => {
    const good = schema.safeParse({
      date: ["2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z"],
    });
    expect(good.success).toBe(true);

    const tooFew = schema.safeParse({ date: ["2026-01-01T00:00:00Z"] });
    expect(tooFew.success).toBe(false);
  });

  it("excludes non-filterable fields (message)", () => {
    const result = schema.safeParse({ message: "hello" });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).not.toHaveProperty("message");
    }
  });

  it("validates input string fields", () => {
    const good = schema.safeParse({ host: "example.com" });
    expect(good.success).toBe(true);

    const bad = schema.safeParse({ host: 123 });
    expect(bad.success).toBe(false);
  });

  it("validates input number fields", () => {
    const good = schema.safeParse({ status: 200 });
    expect(good.success).toBe(true);

    const bad = schema.safeParse({ status: "200" });
    expect(bad.success).toBe(false);
  });

  it("validates checkbox enum arrays", () => {
    const good = schema.safeParse({ level: ["info", "warn"] });
    expect(good.success).toBe(true);

    const bad = schema.safeParse({ level: ["invalid"] });
    expect(bad.success).toBe(false);
  });

  it("validates slider tuples", () => {
    const good = schema.safeParse({ latency: [100, 500] });
    expect(good.success).toBe(true);

    const badType = schema.safeParse({ latency: ["100", "500"] });
    expect(badType.success).toBe(false);

    const tooFew = schema.safeParse({ latency: [100] });
    expect(tooFew.success).toBe(false);
  });

  it("validates checkbox array for regions", () => {
    const good = schema.safeParse({ regions: ["ams", "fra"] });
    expect(good.success).toBe(true);

    const bad = schema.safeParse({ regions: ["unknown"] });
    expect(bad.success).toBe(false);
  });

  it("all fields are optional", () => {
    const result = schema.safeParse({});
    expect(result.success).toBe(true);
  });

  it("allows partial combinations", () => {
    const result = schema.safeParse({ level: ["error"], latency: [0, 1000] });
    expect(result.success).toBe(true);
  });
});

describe("generateAIOutputSchema — operators", () => {
  const plain = generateAIOutputSchema(testSchema.definition);
  const withOps = generateAIOutputSchema(testSchema.definition, {
    operators: ["not", "is", "isNot", "gt", "gte", "lt", "lte"],
  });

  it("is unchanged without the option", () => {
    const again = generateAIOutputSchema(testSchema.definition, {});
    for (const input of [
      { level: ["error"], host: "a", latency: [1, 2] },
      { level: { operator: "not", value: ["error"] } },
    ]) {
      expect(again.safeParse(input).success).toBe(
        plain.safeParse(input).success,
      );
    }
    expect(
      plain.safeParse({ level: { operator: "not", value: ["error"] } }).success,
    ).toBe(false);
  });

  it("still accepts every plain value", () => {
    const input = {
      level: ["error"],
      host: "a",
      latency: [1, 2],
      status: 200,
      regions: ["ams"],
      date: ["2024-01-01T00:00:00Z", "2024-01-02T00:00:00Z"],
    };
    expect(withOps.parse(input)).toEqual(plain.parse(input));
  });

  it("accepts the operators each filter type takes", () => {
    const input = {
      level: { operator: "not", value: ["error"] },
      host: { operator: "is", value: "a" },
      latency: { operator: "gte", value: [500] },
      status: { operator: "lt", value: 500 },
      regions: { operator: "not", value: ["ams"] },
    };
    expect(withOps.parse(input)).toEqual(input);
  });

  it("asks for a slider comparison in the shape the parser returns", () => {
    const operators = ["gte"] as const;
    const parsed = parseAIResponse(
      testSchema.definition,
      { latency: { operator: "gte", value: 500 } },
      { operators },
    );
    expect(parsed).toEqual({ latency: { operator: "gte", value: [500] } });
    expect(withOps.safeParse(parsed).success).toBe(true);
    for (const value of [500, [100, 500], []]) {
      expect(
        withOps.safeParse({ latency: { operator: "gte", value } }).success,
        JSON.stringify(value),
      ).toBe(false);
    }
  });

  it("rejects the ones it does not", () => {
    for (const input of [
      { level: { operator: "gt", value: ["error"] } },
      { host: { operator: "gt", value: "a" } },
      { latency: { operator: "not", value: 5 } },
      { status: { operator: "is", value: 5 } },
      { date: { operator: "gt", value: ["2024-01-01", "2024-01-02"] } },
      { level: { operator: "not", value: ["nope"] } },
    ]) {
      expect(withOps.safeParse(input).success, JSON.stringify(input)).toBe(
        false,
      );
    }
  });

  it("keeps the field descriptions", () => {
    expect(withOps.shape.level.description).toBe(plain.shape.level.description);
    expect(withOps.shape.latency.description).toBe(
      plain.shape.latency.description,
    );
  });
});

describe("aiOperatorsFor", () => {
  const { level, host, latency, date, status, message } = testSchema.definition;
  const ALL = ["not", "is", "isNot", "gt", "gte", "lt", "lte"] as const;

  it("lists the enabled operators the column's filter takes", () => {
    expect(aiOperatorsFor(resolveColumn(level), ALL)).toEqual(["not"]);
    expect(aiOperatorsFor(resolveColumn(host), ALL)).toEqual([
      "not",
      "is",
      "isNot",
    ]);
    expect(aiOperatorsFor(resolveColumn(latency), ALL)).toEqual([
      "gt",
      "gte",
      "lt",
      "lte",
    ]);
    expect(aiOperatorsFor(resolveColumn(status), ["gte", "is"])).toEqual([
      "gte",
    ]);
    expect(aiOperatorsFor(resolveColumn(date), ALL)).toEqual([]);
  });

  it("is empty for a column without a filter", () => {
    expect(resolveColumn(message).filter).toBeNull();
    expect(aiOperatorsFor(resolveColumn(message), ALL)).toEqual([]);
  });

  it("is empty when nothing is enabled", () => {
    expect(aiOperatorsFor(resolveColumn(level), [])).toEqual([]);
    expect(aiOperatorsFor(resolveColumn(level), undefined)).toEqual([]);
  });
});
