import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { describe, expect, it } from "vitest";
import {
  appOnlyToolMeta,
  pageSearchParams,
  pageUrl,
  TABLE_VIEW_URI,
  TablePageError,
  viewSearch,
  viewToolMeta,
} from "../app";

const schema = createSchema({
  level: field.array(field.stringLiteral(["error", "warn", "info"] as const)),
  host: field.string(),
  date: field.array(field.timestamp()).delimiter("-"),
  sort: field.sort(),
  size: field.number(),
  cursor: field.timestamp(),
}).definition;

describe("tool metadata", () => {
  it("names the view under both the current and the legacy key", () => {
    expect(viewToolMeta()).toEqual({
      ui: { resourceUri: TABLE_VIEW_URI },
      "ui/resourceUri": TABLE_VIEW_URI,
    });
  });

  it("marks the view's tools as callable by the app only", () => {
    expect(appOnlyToolMeta()).toEqual({ ui: { visibility: ["app"] } });
  });
});

describe("pageSearchParams", () => {
  it("keeps the table's columns and the list parameters", () => {
    const params = pageSearchParams(
      "?level=error,warn&host=a&sort=date.desc&cursor=1&direction=next&size=50",
      schema,
    );
    expect(Object.fromEntries(params)).toEqual({
      level: "error,warn",
      host: "a",
      sort: "date.desc",
      cursor: "1",
      direction: "next",
      size: "50",
    });
  });

  it("drops anything else", () => {
    const params = pageSearchParams("?host=a&tenant=b&__proto__=c", schema);
    expect([...params.keys()]).toEqual(["host"]);
  });

  it("reads a query string with or without the leading ?", () => {
    expect(pageSearchParams("host=a", schema).get("host")).toBe("a");
    expect([...pageSearchParams("", schema)]).toEqual([]);
  });

  it("keeps the last value of a repeated key", () => {
    expect(pageSearchParams("?host=a&host=b", schema).getAll("host")).toEqual([
      "b",
    ]);
  });

  it("refuses an overlong request", () => {
    expect(() => pageSearchParams(`?host=${"x".repeat(5000)}`, schema)).toThrow(
      TablePageError,
    );
  });
});

describe("pageUrl", () => {
  const params = new URLSearchParams({ host: "a" });

  it("appends the query", () => {
    expect(pageUrl("https://api.example.com/rows", params)).toBe(
      "https://api.example.com/rows?host=a",
    );
  });

  it("keeps a query the data URL already has", () => {
    expect(pageUrl("https://api.example.com/rows?table=logs", params)).toBe(
      "https://api.example.com/rows?table=logs&host=a",
    );
  });

  it("leaves the URL alone when there is nothing to add", () => {
    expect(pageUrl("https://api.example.com/rows", new URLSearchParams())).toBe(
      "https://api.example.com/rows",
    );
  });
});

describe("viewSearch", () => {
  it("encodes the filters as the table's URL state does", () => {
    expect(
      viewSearch(schema, {
        level: ["error"],
        date: [new Date(1000), new Date(2000)],
        sort: { id: "date", desc: true },
      }),
    ).toBe(`?level=error&date=1000-2000&sort=date.desc`);
  });

  it("leaves paging to the view", () => {
    expect(
      viewSearch(schema, { host: "a", size: 10, cursor: new Date(5) }),
    ).toBe("?host=a");
  });

  it("is empty without filters", () => {
    expect(viewSearch(schema, {})).toBe("");
  });
});
