import {
  ARRAY_DELIMITER,
  FILTER_OPERATORS,
  OPERATOR_PREFIXES,
  SLIDER_DELIMITER,
} from "@dtf/registry/lib/delimiters";
import { field } from "@dtf/registry/lib/store/schema/field";
import { describe, expect, it } from "vitest";
import type { DataTableFilterField } from "../types";
import {
  columnFiltersParserFromSchema,
  COMMAND_SLOT,
  getCommandFilterRange,
  getCommandInputSegments,
  getFieldValueByType,
  getFilterValue,
  getWordByCaretPosition,
  hasCommandOperator,
  notEmpty,
  replaceInputByFieldType,
  serializeFilterValue,
  slotCommandInput,
  splitCommandWordOperator,
  tokenizeFilterInput,
  toPlainCommandInput,
} from "./utils";

// ── getWordByCaretPosition ───────────────────────────────────────────────────

describe("getWordByCaretPosition", () => {
  it("extracts word at start of string", () => {
    expect(
      getWordByCaretPosition({ value: "hello world", caretPosition: 3 }),
    ).toBe("hello");
  });

  it("extracts word at end of string", () => {
    expect(
      getWordByCaretPosition({ value: "hello world", caretPosition: 8 }),
    ).toBe("world");
  });

  it("extracts middle word", () => {
    expect(
      getWordByCaretPosition({ value: "a bb ccc", caretPosition: 3 }),
    ).toBe("bb");
  });

  it("handles caret at start", () => {
    expect(getWordByCaretPosition({ value: "word", caretPosition: 0 })).toBe(
      "word",
    );
  });

  it("handles caret at end", () => {
    expect(getWordByCaretPosition({ value: "word", caretPosition: 4 })).toBe(
      "word",
    );
  });

  it("handles single word", () => {
    expect(
      getWordByCaretPosition({ value: "level:error", caretPosition: 5 }),
    ).toBe("level:error");
  });
});

// ── tokenizeFilterInput ──────────────────────────────────────────────────────

describe("tokenizeFilterInput", () => {
  it("tokenizes simple key:value pairs", () => {
    expect(tokenizeFilterInput("name:john regions:ams")).toEqual([
      ["name", "john"],
      ["regions", "ams"],
    ]);
  });

  it("handles double-quoted values with spaces", () => {
    expect(tokenizeFilterInput('name:"john doe" regions:ams')).toEqual([
      ["name", "john doe"],
      ["regions", "ams"],
    ]);
  });

  it("handles single-quoted values with spaces", () => {
    expect(tokenizeFilterInput("name:'john doe'")).toEqual([
      ["name", "john doe"],
    ]);
  });

  it("returns empty array for empty input", () => {
    expect(tokenizeFilterInput("")).toEqual([]);
    expect(tokenizeFilterInput("   ")).toEqual([]);
  });

  it("ignores text without key:value format", () => {
    expect(tokenizeFilterInput("just some text")).toEqual([]);
  });

  it("handles comma-delimited values", () => {
    expect(tokenizeFilterInput("level:error,warn,info")).toEqual([
      ["level", "error,warn,info"],
    ]);
  });

  it("handles URLs in quoted values", () => {
    expect(tokenizeFilterInput('url:"https://example.com/path"')).toEqual([
      ["url", "https://example.com/path"],
    ]);
  });
});

describe("tokenizeFilterInput — unchanged by filter operators", () => {
  // the tokenizer as it was before operators, kept here as the oracle
  const before = (input: string) => {
    const results: Array<[string, string]> = [];
    const regex = /(\w+):(?:"([^"]*)"|'([^']*)'|(\S+))/g;
    let match;
    while ((match = regex.exec(input.trim())) !== null) {
      results.push([match[1], match[2] ?? match[3] ?? match[4]]);
    }
    return results;
  };

  it.each([
    "level:!error host:=api latency:>=500",
    'name:!"a b" level:error',
    "name:='a b' x:y",
    'name:"!foo" a:"b c" d:\'e f\'',
    'name:"unclosed level:error',
    "a: b:c d:",
    "a:b:c:d e::f",
    "http://x.y/z?a=b key:v",
    "  a:1   b:2  ",
    'a:"" b:\'\' c:"',
    "a-level:error über:x x:ü",
    'a:!"b c" d:e',
  ])("%s", (input) => {
    expect(tokenizeFilterInput(input)).toEqual(before(input));
  });
});

// ── serializeFilterValue ─────────────────────────────────────────────────────

describe("serializeFilterValue", () => {
  it("returns value as-is when no spaces", () => {
    expect(serializeFilterValue("error")).toBe("error");
  });

  it("wraps value in quotes when it contains spaces", () => {
    expect(serializeFilterValue("john doe")).toBe('"john doe"');
  });

  it("handles empty string", () => {
    expect(serializeFilterValue("")).toBe("");
  });
});

// ── getFieldValueByType ──────────────────────────────────────────────────────

describe("getFieldValueByType", () => {
  it("returns null when field is undefined", () => {
    expect(getFieldValueByType({ field: undefined, value: "test" })).toBeNull();
  });

  it("joins slider array values with dash delimiter", () => {
    const field = {
      type: "slider",
      label: "Latency",
      value: "latency",
      min: 0,
      max: 100,
    } as DataTableFilterField<any>;
    expect(getFieldValueByType({ field, value: [0, 100] })).toBe("0-100");
  });

  it("joins checkbox array values with comma delimiter", () => {
    const field = {
      type: "checkbox",
      label: "Level",
      value: "level",
    } as DataTableFilterField<any>;
    expect(getFieldValueByType({ field, value: ["error", "warn"] })).toBe(
      "error,warn",
    );
  });

  it("splits checkbox string value into array", () => {
    const field = {
      type: "checkbox",
      label: "Level",
      value: "level",
    } as DataTableFilterField<any>;
    expect(getFieldValueByType({ field, value: "error,warn" })).toEqual([
      "error",
      "warn",
    ]);
  });

  it("joins timerange date array with dash delimiter", () => {
    const d1 = new Date("2024-01-01");
    const d2 = new Date("2024-01-31");
    const field = {
      type: "timerange",
      label: "Date",
      value: "date",
    } as DataTableFilterField<any>;
    const result = getFieldValueByType({ field, value: [d1, d2] });
    expect(result).toBe(`${d1.getTime()}-${d2.getTime()}`);
  });

  it("returns single date as getTime()", () => {
    const d = new Date("2024-01-15");
    const field = {
      type: "timerange",
      label: "Date",
      value: "date",
    } as DataTableFilterField<any>;
    expect(getFieldValueByType({ field, value: d })).toBe(d.getTime());
  });

  it("returns input value as-is", () => {
    const field = {
      type: "input",
      label: "Path",
      value: "path",
    } as DataTableFilterField<any>;
    expect(getFieldValueByType({ field, value: "test" })).toBe("test");
  });
});

// ── getFilterValue ───────────────────────────────────────────────────────────

describe("getFilterValue", () => {
  it("returns 1 when value includes currentWord (case-insensitive)", () => {
    expect(
      getFilterValue({
        value: "level:error",
        search: "",
        currentWord: "level",
      }),
    ).toBe(1);
  });

  it("returns 0 when value does not match", () => {
    expect(
      getFilterValue({
        value: "level:error",
        search: "",
        currentWord: "status",
      }),
    ).toBe(0);
  });

  it("handles suggestion: prefix", () => {
    expect(
      getFilterValue({
        value: "suggestion:level:error",
        search: "error",
        currentWord: "",
      }),
    ).toBe(1);
    expect(
      getFilterValue({
        value: "suggestion:level:error",
        search: "warn",
        currentWord: "",
      }),
    ).toBe(0);
  });

  it("handles checkbox comma-delimited query", () => {
    // "ams" is the last element being typed, so it should match
    expect(
      getFilterValue({
        value: "regions:ams",
        search: "",
        currentWord: "regions:gru,ams",
      }),
    ).toBe(1);
  });

  it("returns 0 for already-selected checkbox value", () => {
    // "ams" already fully matches an earlier position (index 0) and is not the last element
    expect(
      getFilterValue({
        value: "regions:ams",
        search: "",
        currentWord: "regions:ams,gru",
      }),
    ).toBe(0);
  });

  it("matches a query containing colons (splits on the first colon only)", () => {
    // Regression: `split(":")` truncated the query at the second colon, so
    // "https://example.com" was compared as "https" and never matched.
    expect(
      getFilterValue({
        value: "host:https://example.com",
        search: "",
        currentWord: "host:https://example.com",
      }),
    ).toBe(1);
  });

  it("does not match a colon-bearing query against a different value", () => {
    expect(
      getFilterValue({
        value: "host:https://other.com",
        search: "",
        currentWord: "host:https://example.com",
      }),
    ).toBe(0);
  });
});

// ── notEmpty ─────────────────────────────────────────────────────────────────

describe("notEmpty", () => {
  it("returns true for non-null values", () => {
    expect(notEmpty("hello")).toBe(true);
    expect(notEmpty(0)).toBe(true);
    expect(notEmpty(false)).toBe(true);
    expect(notEmpty("")).toBe(true);
  });

  it("returns false for null", () => {
    expect(notEmpty(null)).toBe(false);
  });

  it("returns false for undefined", () => {
    expect(notEmpty(undefined)).toBe(false);
  });
});

// ── getCommandInputSegments ──────────────────────────────────────────────────

describe("getCommandInputSegments", () => {
  type Row = { level: string; host: string; latency: number; secret: string };

  const schema = {
    level: field.array(field.string()).delimiter(ARRAY_DELIMITER),
    host: field.string(),
    latency: field.array(field.number()).delimiter(SLIDER_DELIMITER),
    secret: field.string(),
  };

  // what the command passes: its fields, without the commandDisabled ones
  const filterFields: DataTableFilterField<Row>[] = [
    { label: "Level", value: "level", type: "checkbox" },
    { label: "Host", value: "host", type: "input" },
    { label: "Latency", value: "latency", type: "slider", min: 0, max: 5000 },
  ];

  const get = (input: string, currentWord?: string) =>
    getCommandInputSegments({ input, schema, filterFields, currentWord });

  it("splits text and filters, keeping the gaps", () => {
    expect(get("level:error,warn  host:api ")).toEqual([
      {
        type: "filter",
        text: "level:error,warn",
        key: "level:",
        invalid: false,
      },
      { type: "text", text: "  " },
      { type: "filter", text: "host:api", key: "host:", invalid: false },
      { type: "text", text: " " },
    ]);
  });

  it("gives the input back when its texts are joined", () => {
    for (const input of [
      "",
      "   ",
      "level:error",
      ' level:error  host:"a b" show me slow requests latency:100-2000 ',
      "foo:bar level: latency:abc a-level:error host:'x y'z",
      "errors from last week: host:api",
    ]) {
      expect(
        get(input)
          .map((s) => s.text)
          .join(""),
      ).toBe(input);
    }
  });

  it("keeps a quoted value with spaces in one filter", () => {
    expect(get('host:"api acme" x')).toEqual([
      { type: "filter", text: 'host:"api acme"', key: "host:", invalid: false },
      { type: "text", text: " x" },
    ]);
  });

  it("leaves unknown keys, disabled fields and sentences as text", () => {
    expect(get("foo:bar secret:x errors since: monday")).toEqual([
      { type: "text", text: "foo:bar secret:x errors since: monday" },
    ]);
  });

  // The parser has always read a key that starts mid-word, so the highlight
  // shows it: the two must agree on what the table filters by.
  it("draws a key that starts mid-word, as the parser reads it", () => {
    expect(get("a-level:error")).toEqual([
      { type: "text", text: "a-" },
      { type: "filter", text: "level:error", key: "level:", invalid: false },
    ]);
    expect(
      columnFiltersParserFromSchema({ schema, filterFields }).parse(
        "a-level:error",
      ),
    ).toEqual({ level: ["error"] });
  });

  it("flags a value the field cannot parse", () => {
    expect(get("latency:abc latency:100-2000")).toEqual([
      { type: "filter", text: "latency:abc", key: "latency:", invalid: true },
      { type: "text", text: " " },
      {
        type: "filter",
        text: "latency:100-2000",
        key: "latency:",
        invalid: false,
      },
    ]);
  });

  it("flags a checkbox value outside the field's declared options", () => {
    const withOptions: DataTableFilterField<Row>[] = [
      {
        label: "Level",
        value: "level",
        type: "checkbox",
        options: ["success", "error"].map((v) => ({ label: v, value: v })),
      },
    ];
    const invalid = (input: string) =>
      getCommandInputSegments({ input, schema, filterFields: withOptions }).map(
        (s) => s.type === "filter" && s.invalid,
      );
    expect(invalid("level:eror")).toEqual([true]);
    expect(invalid("level:error")).toEqual([false]);
    expect(invalid("level:error,success")).toEqual([false]);
    // one wrong entry is enough
    expect(invalid("level:error,sucess")).toEqual([true]);
  });

  it("accepts any checkbox value when the options come from the data", () => {
    expect(get("level:anything")[0]).toMatchObject({ invalid: false });
  });

  it("never flags the word being typed", () => {
    expect(get("latency:abc", "latency:abc")[0]).toMatchObject({
      invalid: false,
    });
  });

  it("highlights exactly the filters the parser reads", () => {
    const input = 'level:error host:"a b" latency:100-2000 foo:bar';
    const highlighted = get(input)
      .filter((s) => s.type === "filter" && !s.invalid)
      .map((s) => s.text.slice(0, s.text.indexOf(":")));
    const parsed = columnFiltersParserFromSchema({
      schema,
      filterFields,
    }).parse(input);
    expect(highlighted).toEqual(Object.keys(parsed));
  });
});

// ── filter operators ─────────────────────────────────────────────────────────

describe("filter operators in the command", () => {
  type Row = {
    level: string;
    method: string;
    host: string;
    latency: number;
    status: number;
    name: string;
  };

  const plain = {
    level: field.array(field.stringLiteral(["error", "warn", "info"] as const)),
    method: field.array(field.string()).delimiter(ARRAY_DELIMITER),
    host: field.string(),
    latency: field.array(field.number()).delimiter(SLIDER_DELIMITER),
    status: field.array(field.number()).delimiter(ARRAY_DELIMITER),
    name: field.string(),
  };
  const schema = {
    level: field.withOperators(plain.level, ["not"]),
    method: field.withOperators(plain.method, ["not"]),
    host: field.withOperators(plain.host, ["not", "is", "isNot"]),
    latency: field.withOperators(plain.latency, ["gt", "gte", "lt", "lte"]),
    status: field.withOperators(plain.status, ["not"]),
    // no operators on this one: `!` is text, as on every field before 0.1.0
    name: plain.name,
  };

  const filterFields: DataTableFilterField<Row>[] = [
    {
      label: "Level",
      value: "level",
      type: "checkbox",
      options: ["error", "warn", "info"].map((v) => ({ label: v, value: v })),
    },
    { label: "Method", value: "method", type: "checkbox" },
    { label: "Host", value: "host", type: "input" },
    { label: "Latency", value: "latency", type: "slider", min: 0, max: 5000 },
    { label: "Status", value: "status", type: "checkbox" },
    { label: "Name", value: "name", type: "input" },
  ];

  const parser = columnFiltersParserFromSchema({ schema, filterFields });
  const legacy = columnFiltersParserFromSchema({ schema: plain, filterFields });
  const get = (input: string, currentWord?: string) =>
    getCommandInputSegments({ input, schema, filterFields, currentWord });

  it.each([
    ["level:!error", { level: { operator: "not", value: ["error"] } }],
    [
      "method:!GET,POST",
      { method: { operator: "not", value: ["GET", "POST"] } },
    ],
    [
      "host:=api.acme-shop.com",
      { host: { operator: "is", value: "api.acme-shop.com" } },
    ],
    ["host:!=api", { host: { operator: "isNot", value: "api" } }],
    ["host:!api", { host: { operator: "not", value: "api" } }],
    ["latency:>500", { latency: { operator: "gt", value: [500] } }],
    ["latency:>=500", { latency: { operator: "gte", value: [500] } }],
    ["latency:<500", { latency: { operator: "lt", value: [500] } }],
    ["latency:<=500", { latency: { operator: "lte", value: [500] } }],
    ["status:!200", { status: { operator: "not", value: [200] } }],
  ])("parses %s and writes it back", (input, expected) => {
    expect(parser.parse(input)).toEqual(expected);
    const columnFilters = Object.entries(expected).map(([id, value]) => ({
      id,
      value,
    }));
    expect(parser.serialize(columnFilters)).toBe(`${input} `);
  });

  it("reads values without an operator as before", () => {
    const input = 'level:error,warn host:"a b" latency:100-2000 status:200';
    expect(parser.parse(input)).toEqual(legacy.parse(input));
    expect(parser.parse(input)).toEqual({
      level: ["error", "warn"],
      host: "a b",
      latency: [100, 2000],
      status: [200],
    });
    // a single slider value is still the degenerate range
    expect(parser.parse("latency:500")).toEqual({ latency: [500, 500] });
  });

  it("a schema without operators reads every input as it always did", () => {
    for (const input of [
      "level:!error",
      "host:!foo",
      'host:"!foo"',
      'host:!"a b" level:error',
      "host:=x latency:>500",
      "name:~x",
    ]) {
      const tuples = Object.fromEntries(tokenizeFilterInput(input));
      const expected: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(tuples)) {
        const parsed = plain[key as keyof typeof plain]._config.parse(value);
        if (parsed !== null) expected[key] = parsed;
      }
      expect(legacy.parse(input), input).toEqual(expected);
    }
    expect(legacy.parse("host:!foo")).toEqual({ host: "!foo" });
    expect(legacy.serialize([{ id: "host", value: "!foo" }])).toBe(
      "host:!foo ",
    );
    // on the schema with operators, a field without them is read the same
    expect(parser.parse("name:!foo")).toEqual({ name: "!foo" });
    expect(parser.serialize([{ id: "name", value: "!foo" }])).toBe(
      "name:!foo ",
    );
  });

  it("quotes make the value literal; the operator stands before the quote", () => {
    expect(parser.parse('host:"!foo"')).toEqual({ host: "!foo" });
    expect(parser.parse('host:!"foo bar"')).toEqual({
      host: { operator: "not", value: "foo bar" },
    });
    expect(parser.parse("host:='a b'")).toEqual({
      host: { operator: "is", value: "a b" },
    });
    expect(parser.parse('host:!"=foo"')).toEqual({
      host: { operator: "not", value: "=foo" },
    });
  });

  it("writes a literal that starts like an operator in quotes", () => {
    for (const [value, text] of [
      ["!foo", 'host:"!foo" '],
      ["=foo", 'host:"=foo" '],
      ["~foo", 'host:"~foo" '],
      ["a b", 'host:"a b" '],
      [{ operator: "not", value: "foo bar" }, 'host:!"foo bar" '],
      [{ operator: "not", value: "=foo" }, 'host:!"=foo" '],
    ] as const) {
      expect(parser.serialize([{ id: "host", value }])).toBe(text);
      expect(parser.parse(text)).toEqual({ host: value });
    }
  });

  it("reads every operator before a quote", () => {
    const all = { host: field.withOperators(plain.host, FILTER_OPERATORS) };
    const every = columnFiltersParserFromSchema({
      schema: all,
      filterFields,
    });
    for (const operator of FILTER_OPERATORS) {
      const prefix = OPERATOR_PREFIXES[operator];
      expect(every.parse(`host:${prefix}"a b"`), prefix).toEqual({
        host: { operator, value: "a b" },
      });
      expect(every.parse(`host:${prefix}x y`), prefix).toEqual({
        host: { operator, value: "x" },
      });
    }
  });

  it("a comparison on a slider takes exactly one number", () => {
    expect(parser.parse("latency:>=-5")).toEqual({
      latency: { operator: "gte", value: [-5] },
    });
    expect(
      parser.serialize([
        { id: "latency", value: { operator: "gte", value: [-5] } },
      ]),
    ).toBe("latency:>=-5 ");
    // a range under a comparison is not a filter, and is drawn as invalid
    expect(parser.parse("latency:>=100-500")).toEqual({});
    expect(get("latency:>=100-500")).toEqual([
      {
        type: "filter",
        text: "latency:>=100-500",
        key: "latency:",
        invalid: true,
      },
    ]);
  });

  it("ignores an operator the field does not take", () => {
    expect(parser.parse("latency:!5 level:=error host:>5")).toEqual({});
  });

  it("highlights the operator as part of the value", () => {
    expect(get("level:!error,warn latency:>=500")).toEqual([
      {
        type: "filter",
        text: "level:!error,warn",
        key: "level:",
        invalid: false,
      },
      { type: "text", text: " " },
      {
        type: "filter",
        text: "latency:>=500",
        key: "latency:",
        invalid: false,
      },
    ]);
  });

  it("flags an operator the field does not take, or one with a bad value", () => {
    for (const input of [
      "latency:!5",
      "level:=error",
      "host:>5",
      "level:!nope",
      "level:!",
      "latency:>abc",
    ]) {
      expect(get(input)[0], input).toMatchObject({
        type: "filter",
        text: input,
        invalid: true,
      });
    }
    // still never the word being typed
    expect(get("level:!", "level:!")[0]).toMatchObject({ invalid: false });
  });

  it("keeps an operator and its quoted value in one filter", () => {
    expect(get('host:!"a b" level:error')[0]).toEqual({
      type: "filter",
      text: 'host:!"a b"',
      key: "host:",
      invalid: false,
    });
  });

  it("gives the input back when its texts are joined", () => {
    for (const input of [
      "level:!error,warn  host:=api.acme.com ",
      ' host:!"a b"   latency:>=500 and text',
      "latency:!5 level:= host:>5 name:!x",
      'host:!"unclosed level:!error',
      "level:!error host:!=a latency:<=1 status:!200,500 foo:!bar",
    ]) {
      expect(
        get(input)
          .map((segment) => segment.text)
          .join(""),
      ).toBe(input);
    }
  });

  it("highlights exactly the filters the parser reads", () => {
    const input =
      'level:!error host:!"a b" latency:>=100 status:!200 name:!x method:=GET foo:!bar';
    const highlighted = get(input)
      .filter((s) => s.type === "filter" && !s.invalid)
      .map((s) => s.text.slice(0, s.text.indexOf(":")));
    expect(highlighted).toEqual(Object.keys(parser.parse(input)));
    expect(highlighted).toEqual(["level", "host", "latency", "status", "name"]);
  });

  describe("hasCommandOperator", () => {
    it("is true for an operator a field of the command reads", () => {
      expect(
        hasCommandOperator({ schema, filterFields, operator: "not" }),
      ).toBe(true);
      expect(
        hasCommandOperator({ schema, filterFields, operator: "gte" }),
      ).toBe(true);
    });

    it("is false for a schema without operators", () => {
      expect(
        hasCommandOperator({ schema: plain, filterFields, operator: "not" }),
      ).toBe(false);
    });

    it("is false for an operator no field takes", () => {
      expect(
        hasCommandOperator({
          schema: { ...plain, host: field.withOperators(plain.host, ["is"]) },
          filterFields,
          operator: "not",
        }),
      ).toBe(false);
    });

    it("is false for an operator only on a field the command leaves out", () => {
      expect(
        hasCommandOperator({
          schema,
          filterFields: filterFields.filter((f) => f.value !== "latency"),
          operator: "gte",
        }),
      ).toBe(false);
    });
  });

  describe("splitCommandWordOperator", () => {
    it("splits the operator off the word being typed", () => {
      expect(splitCommandWordOperator({ word: "level:!err", schema })).toEqual({
        word: "level:err",
        prefix: "!",
      });
      expect(splitCommandWordOperator({ word: "host:!=a", schema })).toEqual({
        word: "host:a",
        prefix: "!=",
      });
      expect(splitCommandWordOperator({ word: "level:!", schema })).toEqual({
        word: "level:",
        prefix: "!",
      });
    });

    it("leaves everything else alone", () => {
      for (const word of [
        "",
        "level",
        "level:err",
        "name:!x", // no operators on the field
        "level:=err", // not one of the field's operators
        "nope:!x",
        "toString:!x",
      ]) {
        expect(splitCommandWordOperator({ word, schema })).toEqual({
          word,
          prefix: "",
        });
      }
      expect(
        splitCommandWordOperator({ word: "level:!err", schema: plain }),
      ).toEqual({ word: "level:!err", prefix: "" });
    });

    it("lets a suggestion match and keeps the operator on the pick", () => {
      const { word, prefix } = splitCommandWordOperator({
        word: "level:!err",
        schema,
      });
      expect(
        getFilterValue({ value: "level:error", search: "", currentWord: word }),
      ).toBe(1);
      expect(
        replaceInputByFieldType({
          prev: "host:api level:!err",
          currentWord: "level:!err",
          optionValue: "error",
          value: "level:error",
          field: filterFields[0]!,
          operatorPrefix: prefix,
        }),
      ).toBe("host:api level:!error ");
      // a second value after the delimiter keeps the operator as it is
      expect(
        replaceInputByFieldType({
          prev: "level:!error,wa",
          currentWord: "level:!error,wa",
          optionValue: "warn",
          value: "level:warn",
          field: filterFields[0]!,
          operatorPrefix: "!",
        }),
      ).toBe("level:!error,warn ");
    });
  });
});

// ── command slots ────────────────────────────────────────────────────────────

// The input holds the space that ends a filter as an em space, which a font
// draws wide enough for the filter's remove button. Nothing else may widen,
// and the app must never see the character.
describe("command slots", () => {
  type Row = { level: string; host: string; latency: number };

  const schema = {
    level: field.withOperators(
      field.array(field.string()).delimiter(ARRAY_DELIMITER),
      ["not"],
    ),
    host: field.string(),
    latency: field.array(field.number()).delimiter(SLIDER_DELIMITER),
  };
  const filterFields: DataTableFilterField<Row>[] = [
    { label: "Level", value: "level", type: "checkbox" },
    { label: "Host", value: "host", type: "input" },
    { label: "Latency", value: "latency", type: "slider", min: 0, max: 5000 },
  ];
  const segments = (input: string) =>
    getCommandInputSegments({ input, schema, filterFields });
  const slot = (input: string) => slotCommandInput(segments(input));
  const S = COMMAND_SLOT;

  it("turns the space after a filter into a slot", () => {
    expect(slot("level:error host:api foo")).toBe(
      `level:error${S}host:api${S}foo`,
    );
  });

  it("leaves the spaces of free text and of quoted values alone", () => {
    expect(slot('show me host:"my host name" slow requests')).toBe(
      `show me host:"my host name"${S}slow requests`,
    );
  });

  it("takes only the first of several spaces", () => {
    expect(slot("level:error   foo")).toBe(`level:error${S}  foo`);
  });

  it("has no slot after a key the table does not filter by", () => {
    expect(slot("foo:bar baz level: x")).toBe("foo:bar baz level: x");
  });

  it("follows the parser on operators and unclosed quotes", () => {
    expect(slot("level:!error next")).toBe(`level:!error${S}next`);
    // the quote is not closed yet, so the value ends at the first space
    expect(slot('host:"my host')).toBe(`host:"my${S}host`);
  });

  it("puts no slot at the very end without a space", () => {
    expect(slot("level:error")).toBe("level:error");
    expect(slot("level:error ")).toBe(`level:error${S}`);
  });

  it("keeps every character where it was and gives the plain text back", () => {
    for (const input of [
      "",
      "   ",
      "level:error",
      ' level:error  host:"a b" show me slow requests latency:100-2000 ',
      "foo:bar level: latency:abc a-level:error host:'x y'z",
      "level:!error,warn host:api 日本 🙂",
    ]) {
      const slotted = slot(input);
      expect(slotted).toHaveLength(input.length);
      expect(toPlainCommandInput(slotted)).toBe(input);
      // slotting what is already slotted changes nothing
      expect(slot(toPlainCommandInput(slotted))).toBe(slotted);
    }
  });

  it("finds a filter's range, the space after it included", () => {
    const input = "foo level:error host:api";
    const all = segments(input);
    const cut = (index: number) => {
      const [start, end] = getCommandFilterRange(all, index);
      return input.slice(0, start) + input.slice(end);
    };
    // segments: "foo ", level:error, " ", host:api
    expect(cut(1)).toBe("foo host:api");
    expect(cut(3)).toBe("foo level:error ");
  });

  it("gives the same range for the slotted text", () => {
    const input = "level:error host:api rest";
    const slotted = slot(input);
    const [start, end] = getCommandFilterRange(segments(input), 0);
    expect(slotted.slice(start, end)).toBe(`level:error${S}`);
  });
});
