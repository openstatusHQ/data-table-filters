import { describe, expect, it } from "vitest";
import {
  escapeOperatorText,
  FILTER_OPERATORS,
  isFilterOperator,
  isOperatorValue,
  OPERATOR_PREFIXES,
  parseOperatorText,
  readOperatorPrefix,
  serializeOperatorText,
  splitOperator,
  type FilterOperator,
} from "./delimiters";

const text = (value: string) => (value === "" ? null : value);
const list = (value: string) => value.split(",").filter(Boolean);
const integer = (value: string) => {
  const parsed = parseInt(value, 10);
  return Number.isNaN(parsed) ? null : parsed;
};

describe("isFilterOperator", () => {
  it("is true for every operator name", () => {
    for (const operator of FILTER_OPERATORS) {
      expect(isFilterOperator(operator)).toBe(true);
    }
  });

  it("is false for a prefix, an inherited key, or a non-string", () => {
    for (const value of ["!", ">=", "toString", "constructor", "", 1, null]) {
      expect(isFilterOperator(value), String(value)).toBe(false);
    }
  });
});

describe("isOperatorValue", () => {
  it("is true for an operator with a value, whatever the value is", () => {
    expect(isOperatorValue({ operator: "not", value: ["a"] })).toBe(true);
    expect(isOperatorValue({ operator: "gte", value: null })).toBe(true);
    expect(isOperatorValue({ operator: "is", value: undefined })).toBe(true);
  });

  it("is false for anything else", () => {
    for (const value of [
      new Date(0),
      ["not", "a"],
      // no value at all
      { operator: "not" },
      // an inherited key is not an operator
      { operator: "toString", value: 1 },
      { operator: "!", value: 1 },
      { value: 1 },
      "!a",
      5,
      null,
      undefined,
    ]) {
      expect(isOperatorValue(value), JSON.stringify(value)).toBe(false);
    }
  });
});

describe("splitOperator", () => {
  it("takes an operator value apart", () => {
    expect(splitOperator({ operator: "not", value: ["a"] })).toEqual({
      operator: "not",
      value: ["a"],
    });
  });

  it("gives a plain value back with no operator", () => {
    const date = new Date(0);
    for (const value of ["a", 5, [1, 2], date, null, { operator: "nope" }]) {
      expect(splitOperator(value)).toEqual({ operator: null, value });
    }
  });
});

describe("readOperatorPrefix", () => {
  it.each(FILTER_OPERATORS)("reads the prefix of %s", (operator) => {
    expect(readOperatorPrefix(`${OPERATOR_PREFIXES[operator]}500`)).toEqual({
      operator,
      rest: "500",
    });
  });

  it("reads the longest prefix", () => {
    expect(readOperatorPrefix("!=foo")).toEqual({
      operator: "isNot",
      rest: "foo",
    });
    expect(readOperatorPrefix(">=")).toEqual({ operator: "gte", rest: "" });
    expect(readOperatorPrefix("<=<")).toEqual({ operator: "lte", rest: "<" });
  });

  it("leaves text without a prefix alone", () => {
    for (const value of ["foo", "", "a!b", "~!foo", " !foo"]) {
      expect(readOperatorPrefix(value)).toEqual({
        operator: null,
        rest: value,
      });
    }
  });
});

describe("escapeOperatorText", () => {
  it("escapes text that starts like an operator or like the escape", () => {
    for (const value of ["!a", "=a", "<a", ">a", "~a", "!=a", ">=1", "!"]) {
      expect(escapeOperatorText(value)).toBe(`~${value}`);
    }
  });

  it("leaves everything else alone", () => {
    for (const value of ["a", "", "a!b", "a=b", "-5", " !a"]) {
      expect(escapeOperatorText(value)).toBe(value);
    }
  });
});

describe("parseOperatorText / serializeOperatorText", () => {
  const TEXT = ["not", "is", "isNot"] as const;
  const ALL = FILTER_OPERATORS;

  // [encoded, operators, value]
  const table: [string, readonly FilterOperator[], unknown][] = [
    ["foo", TEXT, "foo"],
    ["!foo", TEXT, { operator: "not", value: "foo" }],
    ["=foo", TEXT, { operator: "is", value: "foo" }],
    ["!=foo", TEXT, { operator: "isNot", value: "foo" }],
    [">foo", ALL, { operator: "gt", value: "foo" }],
    [">=foo", ALL, { operator: "gte", value: "foo" }],
    ["<foo", ALL, { operator: "lt", value: "foo" }],
    ["<=foo", ALL, { operator: "lte", value: "foo" }],
    // a plain value that starts like an operator is escaped
    ["~!foo", TEXT, "!foo"],
    ["~=foo", TEXT, "=foo"],
    ["~<foo", TEXT, "<foo"],
    ["~>foo", TEXT, ">foo"],
    ["~~foo", TEXT, "~foo"],
    ["~!=foo", TEXT, "!=foo"],
    // and so is the value under an operator
    ["!~=foo", TEXT, { operator: "not", value: "=foo" }],
    ["!~!foo", TEXT, { operator: "not", value: "!foo" }],
    ["=~~foo", TEXT, { operator: "is", value: "~foo" }],
    ["!=~>foo", TEXT, { operator: "isNot", value: ">foo" }],
  ];

  it.each(table)("round-trips %s", (encoded, operators, value) => {
    expect(parseOperatorText(encoded, operators, text)).toEqual(value);
    expect(serializeOperatorText(value, String)).toBe(encoded);
  });

  it("tells `!=foo` from not `=foo`", () => {
    expect(parseOperatorText("!=foo", TEXT, text)).toEqual({
      operator: "isNot",
      value: "foo",
    });
    expect(
      serializeOperatorText({ operator: "not", value: "=foo" }, String),
    ).toBe("!~=foo");
    // without `isNot` enabled, `!=foo` is still not read as not `=foo`
    expect(parseOperatorText("!=foo", ["not"], text)).toBeNull();
  });

  it("an operator the field does not take is null, not a literal", () => {
    expect(parseOperatorText(">5", TEXT, text)).toBeNull();
    expect(parseOperatorText("!5", [], text)).toBeNull();
  });

  it("an operator with nothing usable under it is null", () => {
    expect(parseOperatorText("!", TEXT, text)).toBeNull();
    expect(parseOperatorText("!~", TEXT, text)).toBeNull();
    expect(parseOperatorText("!,", ["not"], list)).toBeNull();
    expect(parseOperatorText(">abc", ALL, integer)).toBeNull();
  });

  it("a plain value goes to the parser as it is", () => {
    expect(parseOperatorText("", TEXT, text)).toBeNull();
    expect(parseOperatorText("a,b", ["not"], list)).toEqual(["a", "b"]);
    expect(parseOperatorText("", ["not"], list)).toEqual([]);
  });

  it("serializes an empty value to nothing, operator or not", () => {
    const join = (value: string[]) => value.join(",");
    expect(serializeOperatorText([], join)).toBe("");
    expect(serializeOperatorText({ operator: "not", value: [] }, join)).toBe(
      "",
    );
  });

  describe("with an item parser (a list field)", () => {
    const range = (value: string) =>
      value
        .split("-")
        .map(integer)
        .filter((item) => item !== null);
    const parse = (encoded: string) =>
      parseOperatorText(encoded, ALL, range, integer);

    it("reads a comparison as one number, in a list of one", () => {
      expect(parse(">=500")).toEqual({ operator: "gte", value: [500] });
      expect(parse(">=-5")).toEqual({ operator: "gte", value: [-5] });
      expect(parse("<0")).toEqual({ operator: "lt", value: [0] });
    });

    it("anything but one number under a comparison is null", () => {
      for (const encoded of [">=100-500", ">=5-", ">abc", ">5abc", ">--5"]) {
        expect(parse(encoded), encoded).toBeNull();
      }
    });

    it("leaves a plain value and the other operators to the list parser", () => {
      expect(parse("100-500")).toEqual([100, 500]);
      expect(parse("!100-500")).toEqual({
        operator: "not",
        value: [100, 500],
      });
    });
  });
});
