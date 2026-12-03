import { describe, expect, it } from "vitest";
import {
  and,
  dateLiteral,
  identifier,
  literal,
  numberLiteral,
  sqlConst,
  stringLiteral,
  where,
} from "../sql";

describe("identifier", () => {
  it("backtick-quotes a column name, nested ones included", () => {
    expect(identifier("level").sql).toBe("`level`");
    expect(identifier("timing.dns").sql).toBe("`timing.dns`");
    expect(identifier("_ts2").sql).toBe("`_ts2`");
  });

  it("refuses anything that could leave the quotes", () => {
    for (const name of ["", "a`b", "a b", "1col", "a;b", "a)--", "ä", "a\\b"]) {
      expect(() => identifier(name)).toThrow(
        /Not a valid ClickHouse identifier/,
      );
    }
  });
});

describe("stringLiteral", () => {
  it("writes the UTF-8 bytes in hex", () => {
    expect(stringLiteral("abc").sql).toBe("unhex('616263')");
    expect(stringLiteral("").sql).toBe("unhex('')");
    expect(stringLiteral("é").sql).toBe("unhex('c3a9')");
  });

  it("keeps only hex digits between the quotes, whatever the value", () => {
    for (const [value, expected] of [
      ["x' OR 1=1 --", "7827204f5220313d31202d2d"],
      ["50%", "353025"],
      ["{{x}}", "7b7b787d7d"],
      ["a\\'b", "615c2762"],
      ["\u0000", "00"],
    ] as const) {
      expect(stringLiteral(value).sql).toBe(`unhex('${expected}')`);
    }
  });
});

describe("numberLiteral", () => {
  it("writes a finite number", () => {
    expect(numberLiteral(42).sql).toBe("42");
    expect(numberLiteral(-1.5).sql).toBe("-1.5");
  });

  it("writes infinities as ClickHouse's inf", () => {
    expect(numberLiteral(Infinity).sql).toBe("inf");
    expect(numberLiteral(-Infinity).sql).toBe("-inf");
  });

  it("refuses NaN and non-numbers", () => {
    expect(() => numberLiteral(Number.NaN)).toThrow(TypeError);
    expect(() => numberLiteral("1; DROP" as unknown as number)).toThrow(
      TypeError,
    );
  });
});

describe("dateLiteral", () => {
  it("writes epoch milliseconds in UTC", () => {
    expect(dateLiteral(new Date(1705314600123)).sql).toBe(
      "fromUnixTimestamp64Milli(toInt64(1705314600123), 'UTC')",
    );
  });

  it("refuses an invalid date", () => {
    expect(() => dateLiteral(new Date(Number.NaN))).toThrow(TypeError);
  });
});

describe("literal", () => {
  it("dispatches on the value's type", () => {
    expect(literal("a").sql).toBe("unhex('61')");
    expect(literal(1).sql).toBe("1");
    expect(literal(true).sql).toBe("true");
    expect(literal(false).sql).toBe("false");
    expect(literal(new Date(0)).sql).toContain("toInt64(0)");
  });

  it("refuses anything else", () => {
    expect(() => literal({} as unknown as string)).toThrow(TypeError);
  });
});

describe("and / where", () => {
  it("parenthesizes each part", () => {
    expect(and([sqlConst("a = 1"), sqlConst("b = 2 OR c = 3")])!.sql).toBe(
      "(a = 1) AND (b = 2 OR c = 3)",
    );
  });

  it("is empty without parts", () => {
    expect(and([])).toBeUndefined();
    expect(where(undefined).sql).toBe("");
    expect(where(sqlConst("x")).sql).toBe(" WHERE x");
  });
});
