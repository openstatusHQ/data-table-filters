import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { schemaToZod } from "../schema-to-zod";
import {
  buildViewUrl,
  filtersToToolInput,
  mergeViewFilters,
  parseViewLink,
  parseViewUrlOption,
  ViewLinkError,
} from "../view";

const LEVELS = ["error", "warn", "info"] as const;

const schema = createSchema({
  level: field.array(field.stringLiteral(LEVELS)),
  host: field.string(),
  latency: field.array(field.number()).delimiter("-"),
  date: field.array(field.timestamp()).delimiter("-"),
  sort: field.sort(),
  size: field.number(),
  cursor: field.string(),
  direction: field.string(),
}).definition;

const base = parseViewUrlOption("https://app.example.com/logs");

/** A link that is expected to exist: every case here but the too-long one. */
function link(from: URL, filters: Record<string, unknown>): string {
  const url = buildViewUrl(from, schema, filters);
  if (url === undefined) throw new Error("expected a view link");
  return url;
}

describe("parseViewUrlOption", () => {
  it("accepts an absolute http(s) URL", () => {
    expect(parseViewUrlOption("https://app.example.com/logs").href).toBe(
      "https://app.example.com/logs",
    );
    expect(parseViewUrlOption("http://localhost:3000/logs").port).toBe("3000");
  });

  it("rejects a relative path, which a person could not open", () => {
    expect(() => parseViewUrlOption("/logs")).toThrow(/absolute URL/);
  });

  // The URL is in every tool result, so a credential in it would leak.
  it("rejects a URL carrying a username or password, without echoing it", () => {
    for (const url of [
      "https://user:hunter2@app.example.com/logs",
      "https://token@app.example.com/logs",
    ]) {
      expect(() => parseViewUrlOption(url)).toThrow(/username or password/);
      try {
        parseViewUrlOption(url);
      } catch (error) {
        expect(String(error)).not.toContain("hunter2");
        expect(String(error)).not.toContain("token@");
      }
    }
  });

  it("rejects other schemes", () => {
    expect(() => parseViewUrlOption("javascript:alert(1)")).toThrow(
      /http\(s\)/,
    );
  });
});

describe("buildViewUrl", () => {
  it("is the bare page when nothing is filtered", () => {
    expect(buildViewUrl(base, schema, {})).toBe("https://app.example.com/logs");
  });

  it("serializes filters and sort the way the page's URL state does", () => {
    const url = new URL(
      link(base, {
        level: ["error", "warn"],
        host: "api.example.com",
        latency: [100, 500],
        date: [new Date(1700000000000), new Date(1700003600000)],
        sort: { id: "latency", desc: true },
      }),
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      level: "error,warn",
      host: "api.example.com",
      latency: "100-500",
      date: "1700000000000-1700003600000",
      sort: "latency.desc",
    });
  });

  it("leaves paging out: it is not part of what a person looks at", () => {
    const url = new URL(
      link(base, {
        host: "x",
        size: 10,
        cursor: "abc",
        direction: "next",
      }),
    );
    expect([...url.searchParams.keys()]).toEqual(["host"]);
  });

  it("keeps the page's own parameters", () => {
    const withTable = parseViewUrlOption(
      "https://app.example.com/tables?manifest=%2Fapi%2Flogs%2Fschema",
    );
    const url = new URL(link(withTable, { host: "x" }));
    expect(url.searchParams.get("manifest")).toBe("/api/logs/schema");
    expect(url.searchParams.get("host")).toBe("x");
  });

  // Overwriting the page's parameter would link to something else, and the
  // link could not be read back.
  it("never overwrites a parameter of the page with a filter of the same name", () => {
    const withHost = parseViewUrlOption(
      "https://app.example.com/logs?host=tenant-a",
    );
    const built = link(withHost, {
      host: "api.example.com",
      level: ["error"],
    });
    expect(new URL(built).searchParams.get("host")).toBe("tenant-a");
    expect(parseViewLink(built, withHost, schema)).toEqual({
      level: ["error"],
    });
    expect(parseViewLink("?host=x&level=warn", withHost, schema)).toEqual({
      level: ["warn"],
    });
  });

  // `parseViewLink` refuses a link over the limit, so one is never built.
  it("returns no link when it would be too long to read back", () => {
    expect(
      buildViewUrl(base, schema, { host: "a".repeat(5000) }),
    ).toBeUndefined();
    const fits = buildViewUrl(base, schema, { host: "a".repeat(100) });
    expect(fits).toBeDefined();
    expect(parseViewLink(fits!, base, schema)).toEqual({
      host: "a".repeat(100),
    });
  });

  it("does not change the configured URL", () => {
    buildViewUrl(base, schema, { host: "x" });
    expect(base.search).toBe("");
  });
});

describe("parseViewLink", () => {
  it("round-trips what buildViewUrl wrote", () => {
    const filters = {
      level: ["error"],
      host: "api.example.com",
      latency: [100, 500],
      date: [new Date(1700000000000), new Date(1700003600000)],
      sort: { id: "date", desc: false },
    };
    expect(parseViewLink(link(base, filters), base, schema)).toEqual(filters);
  });

  it("accepts a bare query string", () => {
    expect(parseViewLink("?level=error,info", base, schema)).toEqual({
      level: ["error", "info"],
    });
  });

  it("tolerates a trailing slash and surrounding whitespace", () => {
    expect(
      parseViewLink("  https://app.example.com/logs/?host=x \n", base, schema),
    ).toEqual({ host: "x" });
  });

  it("ignores paging and parameters that are not filters", () => {
    expect(
      parseViewLink(
        "https://app.example.com/logs?host=x&size=5&cursor=9&uuid=row-1",
        base,
        schema,
      ),
    ).toEqual({ host: "x" });
  });

  it("drops values the schema cannot parse", () => {
    expect(
      parseViewLink("?level=nope&latency=abc&host=x", base, schema),
    ).toEqual({ level: [], latency: [], host: "x" });
  });

  it("rejects a link to another page or another origin", () => {
    for (const link of [
      "https://app.example.com/orders?host=x",
      "https://evil.example.com/logs?host=x",
      "http://app.example.com/logs?host=x",
    ]) {
      expect(() => parseViewLink(link, base, schema)).toThrow(ViewLinkError);
    }
  });

  it("rejects a link that picks a different table on the same page", () => {
    const withTable = parseViewUrlOption(
      "https://app.example.com/tables?manifest=logs",
    );
    expect(() =>
      parseViewLink(
        "https://app.example.com/tables?manifest=orders&host=x",
        withTable,
        schema,
      ),
    ).toThrow(/not a view of this table/);
    expect(
      parseViewLink(
        "https://app.example.com/tables?manifest=logs&host=x",
        withTable,
        schema,
      ),
    ).toEqual({ host: "x" });
  });

  it("rejects empty, oversized and non-URL input", () => {
    expect(() => parseViewLink("  ", base, schema)).toThrow(/empty/);
    expect(() =>
      parseViewLink(`?host=${"a".repeat(5000)}`, base, schema),
    ).toThrow(/too long/);
    expect(() => parseViewLink("logs with errors", base, schema)).toThrow(
      /not a URL/,
    );
  });
});

describe("filtersToToolInput", () => {
  it("turns dates into Unix ms and leaves the rest alone", () => {
    expect(
      filtersToToolInput(schema, {
        level: ["error"],
        latency: [1, 2],
        date: [new Date(1700000000000), new Date(1700003600000)],
        sort: { id: "date", desc: true },
      }),
    ).toEqual({
      level: ["error"],
      latency: [1, 2],
      date: [1700000000000, 1700003600000],
      sort: { id: "date", desc: true },
    });
  });

  it("omits paging, empty values and unknown keys", () => {
    expect(
      filtersToToolInput(schema, {
        level: [],
        host: null,
        size: 10,
        cursor: "x",
        unknown: 1,
      }),
    ).toEqual({});
  });
});

describe("mergeViewFilters", () => {
  const zod = schemaToZod(schema);

  it("lays explicit filters over the link's", () => {
    expect(
      mergeViewFilters(
        "?level=error&host=a",
        { host: "b", size: 5 },
        base,
        schema,
        zod,
      ),
    ).toEqual({ level: ["error"], host: "b", size: 5 });
  });

  it("uses the link alone when no filters are passed", () => {
    expect(mergeViewFilters("?host=a", undefined, base, schema, zod)).toEqual({
      host: "a",
    });
  });

  it("drops the link's filter on an array column given an empty array", () => {
    const merged = mergeViewFilters(
      "?level=error&host=a",
      { level: [] },
      base,
      schema,
      zod,
    );
    expect(merged).toEqual({ level: [], host: "a" });
    // An empty array is no filter: it is not echoed back or put in a link.
    expect(filtersToToolInput(schema, merged)).toEqual({ host: "a" });
  });

  it("refuses a link whose filters the tool itself would not accept", () => {
    // The tool only sorts by `latency`; the link asks for another column.
    const strict = zod.extend({
      sort: z.object({ id: z.enum(["latency"]), desc: z.boolean() }).optional(),
    });
    expect(() =>
      mergeViewFilters("?sort=host.desc", undefined, base, schema, strict),
    ).toThrow("do not fit this table (`sort`)");
  });
});

describe("operator values in a view link", () => {
  const withOps = createSchema({
    level: field.withOperators(
      field.array(field.stringLiteral(["error", "warn", "info"] as const)),
      ["not"],
    ),
    host: field.withOperators(field.string(), ["not", "is", "isNot"]),
    latency: field.withOperators(field.array(field.number()).delimiter("-"), [
      "gt",
      "gte",
      "lt",
      "lte",
    ]),
  }).definition;

  const filters = {
    level: { operator: "not", value: ["error", "warn"] },
    host: "!literal",
    latency: { operator: "gte", value: [500] },
  };

  it("round-trips through the link with the wire prefixes", () => {
    const url = buildViewUrl(base, withOps, filters);
    expect(Object.fromEntries(new URL(url!).searchParams)).toEqual({
      level: "!error,warn",
      host: "~!literal",
      latency: ">=500",
    });
    expect(parseViewLink(url!, base, withOps)).toEqual(filters);
  });

  it("is passed to the tool as it is", () => {
    expect(filtersToToolInput(withOps, filters)).toEqual(filters);
  });
});
