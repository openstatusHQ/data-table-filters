import { describe, expect, it } from "vitest";
import {
  field,
  parseSortList,
  parseSortValue,
  serializeSortList,
  serializeSortValue,
  toSortList,
} from "./field";

describe("field builders", () => {
  // -- string --

  describe("field.string()", () => {
    const f = field.string();

    it("has type 'string' and default null", () => {
      expect(f._config.type).toBe("string");
      expect(f._config.defaultValue).toBeNull();
    });

    it("serializes string to string", () => {
      expect(f._config.serialize("hello")).toBe("hello");
    });

    it("serializes null to empty string", () => {
      expect(f._config.serialize(null)).toBe("");
    });

    it("parses non-empty string", () => {
      expect(f._config.parse("hello")).toBe("hello");
    });

    it("parses empty string to null", () => {
      expect(f._config.parse("")).toBeNull();
    });
  });

  // -- number --

  describe("field.number()", () => {
    const f = field.number();

    it("has type 'number' and default null", () => {
      expect(f._config.type).toBe("number");
      expect(f._config.defaultValue).toBeNull();
    });

    it("serializes number to string", () => {
      expect(f._config.serialize(42)).toBe("42");
    });

    it("parses valid integer string", () => {
      expect(f._config.parse("42")).toBe(42);
    });

    it("parses negative numbers", () => {
      expect(f._config.parse("-5")).toBe(-5);
    });

    it("returns null for NaN", () => {
      expect(f._config.parse("abc")).toBeNull();
    });

    it("returns null for empty string", () => {
      expect(f._config.parse("")).toBeNull();
    });
  });

  // -- boolean --

  describe("field.boolean()", () => {
    const f = field.boolean();

    it("has type 'boolean' and default null", () => {
      expect(f._config.type).toBe("boolean");
    });

    it("serializes true/false to string", () => {
      expect(f._config.serialize(true)).toBe("true");
      expect(f._config.serialize(false)).toBe("false");
    });

    it("parses 'true' and 'false'", () => {
      expect(f._config.parse("true")).toBe(true);
      expect(f._config.parse("false")).toBe(false);
    });

    it("returns null for other strings", () => {
      expect(f._config.parse("yes")).toBeNull();
      expect(f._config.parse("")).toBeNull();
    });
  });

  // -- timestamp --

  describe("field.timestamp()", () => {
    const f = field.timestamp();

    it("has type 'timestamp' and default null", () => {
      expect(f._config.type).toBe("timestamp");
    });

    it("serializes Date to epoch ms string", () => {
      const d = new Date("2024-01-15T00:00:00Z");
      expect(f._config.serialize(d)).toBe(String(d.getTime()));
    });

    it("parses epoch ms string to Date", () => {
      const d = new Date("2024-01-15T00:00:00Z");
      const parsed = f._config.parse(String(d.getTime()));
      expect(parsed).toBeInstanceOf(Date);
      expect((parsed as Date).getTime()).toBe(d.getTime());
    });

    it("returns null for empty string", () => {
      expect(f._config.parse("")).toBeNull();
    });

    it("returns null for invalid time", () => {
      expect(f._config.parse("abc")).toBeNull();
    });
  });

  // -- stringLiteral --

  describe("field.stringLiteral()", () => {
    const LEVELS = ["error", "warn", "info"] as const;
    const f = field.stringLiteral(LEVELS);

    it("has type 'stringLiteral'", () => {
      expect(f._config.type).toBe("stringLiteral");
    });

    it("parses valid literal", () => {
      expect(f._config.parse("error")).toBe("error");
    });

    it("returns null for invalid literal", () => {
      expect(f._config.parse("debug")).toBeNull();
    });

    it("returns null for empty string", () => {
      expect(f._config.parse("")).toBeNull();
    });
  });

  // -- array --

  describe("field.array()", () => {
    it("has type 'array' and default []", () => {
      const f = field.array(field.string());
      expect(f._config.type).toBe("array");
      expect(f._config.defaultValue).toEqual([]);
    });

    it("serializes array of strings with comma delimiter", () => {
      const f = field.array(field.stringLiteral(["a", "b", "c"] as const));
      expect(f._config.serialize(["a", "b"])).toBe("a,b");
    });

    it("parses comma-delimited string", () => {
      const f = field.array(field.stringLiteral(["a", "b", "c"] as const));
      expect(f._config.parse("a,b")).toEqual(["a", "b"]);
    });

    it("returns empty array for empty string", () => {
      const f = field.array(field.string());
      expect(f._config.parse("")).toEqual([]);
    });

    it("filters out null items from parsed array", () => {
      const LEVELS = ["error", "warn"] as const;
      const f = field.array(field.stringLiteral(LEVELS));
      // "unknown" is not a valid literal, should be filtered out
      expect(f._config.parse("error,unknown,warn")).toEqual(["error", "warn"]);
    });

    it("uses SLIDER_DELIMITER for number arrays by default", () => {
      const f = field.array(field.number());
      expect(f._config.delimiter).toBe("-");
    });

    it("uses ARRAY_DELIMITER for string arrays by default", () => {
      const f = field.array(field.string());
      expect(f._config.delimiter).toBe(",");
    });
  });

  // -- sort --

  describe("field.sort()", () => {
    const f = field.sort();

    it("has type 'sort' and default null", () => {
      expect(f._config.type).toBe("sort");
      expect(f._config.defaultValue).toBeNull();
    });

    it("serializes sort object to string", () => {
      expect(f._config.serialize({ id: "latency", desc: true })).toBe(
        "latency.desc",
      );
      expect(f._config.serialize({ id: "name", desc: false })).toBe("name.asc");
    });

    it("serializes null to empty string", () => {
      expect(f._config.serialize(null)).toBe("");
    });

    it("parses sort string", () => {
      expect(f._config.parse("latency.desc")).toEqual({
        id: "latency",
        desc: true,
      });
      expect(f._config.parse("name.asc")).toEqual({ id: "name", desc: false });
    });

    it("returns null for empty string", () => {
      expect(f._config.parse("")).toBeNull();
    });

    // Regression: the direction was read after the *first* dot, so a nested
    // column key came back as its first segment, ascending.
    it("reads the direction after the last dot of a dotted column key", () => {
      expect(f._config.parse("timing.dns.desc")).toEqual({
        id: "timing.dns",
        desc: true,
      });
      expect(f._config.parse("a.b.c.asc")).toEqual({
        id: "a.b.c",
        desc: false,
      });
    });

    it("round-trips a dotted column key", () => {
      const value = { id: "timing.dns", desc: true };
      expect(f._config.parse(f._config.serialize(value))).toEqual(value);
    });

    it("takes a value without a direction whole, ascending", () => {
      expect(f._config.parse("date")).toEqual({ id: "date", desc: false });
      expect(f._config.parse("timing.dns")).toEqual({
        id: "timing.dns",
        desc: false,
      });
    });

    it("returns null when only a direction is left", () => {
      expect(f._config.parse(".desc")).toBeNull();
    });
  });

  // -- fluent API --

  describe(".default()", () => {
    it("sets the default value", () => {
      const f = field.string().default("hello");
      expect(f._config.defaultValue).toBe("hello");
    });
  });

  describe(".delimiter()", () => {
    it("changes delimiter for array fields", () => {
      const f = field.array(field.number()).delimiter("|");
      expect(f._config.delimiter).toBe("|");
      expect(f._config.serialize([1, 2, 3])).toBe("1|2|3");
      expect(f._config.parse("1|2|3")).toEqual([1, 2, 3]);
    });
  });
});

describe("field.withOperators()", () => {
  const text = field.withOperators(field.string(), ["not", "is", "isNot"]);
  const levels = field.withOperators(
    field.array(field.stringLiteral(["error", "warn", "info"] as const)),
    ["not"],
  );
  const range = field.withOperators(
    field.array(field.number()).delimiter("-"),
    ["gt", "gte", "lt", "lte"],
  );

  it("keeps the base type and records the operators", () => {
    expect(text._config.type).toBe("string");
    expect(text._config.operators).toEqual(["not", "is", "isNot"]);
    expect(levels._config.type).toBe("array");
    expect(levels._config.itemConfig?.type).toBe("stringLiteral");
    expect(field.string()._config.operators).toBeUndefined();
  });

  it("returns the builder untouched for an empty operator list", () => {
    const base = field.string();
    expect(field.withOperators(base, [])).toBe(base);
  });

  it("parses a value without a prefix exactly as the base field does", () => {
    for (const input of ["foo", "a b", "", "x!y", "a=b", "1-2"]) {
      expect(text._config.parse(input)).toEqual(
        field.string()._config.parse(input),
      );
    }
    expect(levels._config.parse("error,warn")).toEqual(["error", "warn"]);
    expect(range._config.parse("100-500")).toEqual([100, 500]);
  });

  it("serializes a plain value exactly as the base field does", () => {
    expect(text._config.serialize("foo")).toBe("foo");
    expect(text._config.serialize(null)).toBe("");
    expect(levels._config.serialize(["error", "warn"])).toBe("error,warn");
    expect(levels._config.serialize([])).toBe("");
    expect(range._config.serialize([100, 500])).toBe("100-500");
  });

  it.each([
    ["!foo", { operator: "not", value: "foo" }],
    ["=foo", { operator: "is", value: "foo" }],
    ["!=foo", { operator: "isNot", value: "foo" }],
  ])("round-trips %s on a string", (encoded, value) => {
    expect(text._config.parse(encoded)).toEqual(value);
    expect(text._config.serialize(value as never)).toBe(encoded);
  });

  it("round-trips a negated list", () => {
    const value = { operator: "not" as const, value: ["error", "warn"] };
    expect(levels._config.parse("!error,warn")).toEqual(value);
    expect(levels._config.serialize(value as never)).toBe("!error,warn");
  });

  it.each([
    [">500", "gt"],
    [">=500", "gte"],
    ["<500", "lt"],
    ["<=500", "lte"],
  ])("round-trips %s on a range", (encoded, operator) => {
    const value = { operator, value: [500] };
    expect(range._config.parse(encoded)).toEqual(value);
    expect(range._config.serialize(value as never)).toBe(encoded);
  });

  it("a comparison on a range takes exactly one number", () => {
    // the list parser split on `-`: the sign was lost
    const negative = { operator: "gte" as const, value: [-5] };
    expect(range._config.parse(">=-5")).toEqual(negative);
    expect(range._config.serialize(negative as never)).toBe(">=-5");
    // ...and a second number was silently dropped
    expect(range._config.parse(">=100-500")).toBeNull();
    expect(range._config.parse("<100-")).toBeNull();
    expect(range._config.parse(">5abc")).toBeNull();
    // a plain range is untouched
    expect(range._config.parse("100-500")).toEqual([100, 500]);
  });

  it("an operator the field does not allow is null, not a literal", () => {
    expect(text._config.parse(">5")).toBeNull();
    expect(levels._config.parse("=error")).toBeNull();
    expect(range._config.parse("!5")).toBeNull();
  });

  it("an operator with nothing usable after it is null", () => {
    expect(text._config.parse("!")).toBeNull();
    expect(levels._config.parse("!")).toBeNull();
    expect(levels._config.parse("!nope")).toBeNull();
    expect(range._config.parse(">abc")).toBeNull();
  });

  it("~ marks a literal, and is written when a value starts like an operator", () => {
    for (const literal of ["!foo", "=foo", ">foo", "<foo", "~foo", "!=foo"]) {
      const encoded = text._config.serialize(literal);
      expect(encoded).toBe(`~${literal}`);
      expect(text._config.parse(encoded)).toBe(literal);
    }
  });

  it("escapes the value under an operator too", () => {
    const value = { operator: "not" as const, value: "=foo" };
    expect(text._config.serialize(value)).toBe("!~=foo");
    expect(text._config.parse("!~=foo")).toEqual(value);
  });

  it("serializes an operator with an empty value to nothing", () => {
    expect(levels._config.serialize({ operator: "not", value: [] })).toBe("");
  });

  it("survives .delimiter() and .default()", () => {
    const piped = levels.delimiter("|");
    expect(piped._config.operators).toEqual(["not"]);
    expect(piped._config.parse("!error|warn")).toEqual({
      operator: "not",
      value: ["error", "warn"],
    });
    expect(
      piped._config.serialize({ operator: "not", value: ["error", "warn"] }),
    ).toBe("!error|warn");
    expect(text.default("x")._config.parse("!foo")).toEqual({
      operator: "not",
      value: "foo",
    });
  });
});

describe("field.multiSort()", () => {
  const f = field.multiSort();
  const single = field.sort();

  it("has type 'multiSort' and an empty list as default", () => {
    expect(f._config.type).toBe("multiSort");
    expect(f._config.defaultValue).toEqual([]);
  });

  it("writes the list comma-separated, the primary sort first", () => {
    expect(
      f._config.serialize([
        { id: "latency", desc: true },
        { id: "date", desc: false },
      ]),
    ).toBe("latency.desc,date.asc");
  });

  // Regression guard: an existing URL, request or 0.0.x server must see the
  // very same text for one sort, whichever field wrote it.
  it("writes a single sort byte-for-byte as field.sort() does", () => {
    for (const sort of [
      { id: "latency", desc: true },
      { id: "name", desc: false },
      { id: "timing.dns", desc: true },
    ]) {
      expect(f._config.serialize([sort])).toBe(single._config.serialize(sort));
      expect(serializeSortList([sort])).toBe(serializeSortValue(sort));
    }
  });

  it("reads a single sort as the same column field.sort() reads", () => {
    for (const text of [
      "latency.desc",
      "name.asc",
      "timing.dns.desc",
      "date",
    ]) {
      expect(f._config.parse(text)).toEqual([parseSortValue(text)]);
    }
  });

  it("writes an empty list as nothing, and reads nothing as null", () => {
    expect(f._config.serialize([])).toBe("");
    expect(f._config.parse("")).toBeNull();
    expect(f._config.parse(",")).toBeNull();
  });

  it("parses a list in order, with dotted keys", () => {
    expect(f._config.parse("timing.dns.desc,date.asc,host")).toEqual([
      { id: "timing.dns", desc: true },
      { id: "date", desc: false },
      { id: "host", desc: false },
    ]);
  });

  it("skips empty entries and keeps the first place of a repeated column", () => {
    expect(parseSortList("a.desc,,b.asc,a.asc")).toEqual([
      { id: "a", desc: true },
      { id: "b", desc: false },
    ]);
  });

  it("round-trips", () => {
    const value = [
      { id: "a.b", desc: true },
      { id: "c", desc: false },
    ];
    expect(f._config.parse(f._config.serialize(value))).toEqual(value);
  });

  // A key with the list delimiter cannot be told from two entries, so it is
  // left out of a list rather than written as two other columns.
  it("never writes a column key that contains the list delimiter", () => {
    expect(
      serializeSortList([
        { id: "a,b", desc: true },
        { id: "c", desc: false },
      ]),
    ).toBe("c.asc");
    expect(serializeSortList([{ id: "a,b", desc: true }])).toBe("");
    // The single field is untouched: it never splits.
    expect(single._config.parse("a,b.desc")).toEqual({ id: "a,b", desc: true });
    expect(single._config.serialize({ id: "a,b", desc: true })).toBe(
      "a,b.desc",
    );
  });
});

describe("toSortList", () => {
  it("reads the single value, the list, and nothing", () => {
    expect(toSortList({ id: "a", desc: true })).toEqual([
      { id: "a", desc: true },
    ]);
    expect(
      toSortList([
        { id: "a", desc: true },
        { id: "b", desc: false },
      ]),
    ).toEqual([
      { id: "a", desc: true },
      { id: "b", desc: false },
    ]);
    expect(toSortList(null)).toEqual([]);
    expect(toSortList(undefined)).toEqual([]);
    expect(toSortList([])).toEqual([]);
  });

  it("drops what is not a sort and repeated columns", () => {
    expect(
      toSortList([
        null,
        "a.desc",
        { id: "", desc: true },
        { id: "a" },
        { id: "a", desc: false },
        { id: "a", desc: true },
      ]),
    ).toEqual([{ id: "a", desc: false }]);
  });
});
