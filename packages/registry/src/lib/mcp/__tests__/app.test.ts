import { createSchema, field } from "@dtf/registry/lib/store/schema";
import { describe, expect, it } from "vitest";
import {
  appOnlyToolMeta,
  pageSearchParams,
  pageUrl,
  TABLE_VIEW_URI,
  TablePageError,
  viewResourceMeta,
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

  it("declares that the view needs no origin at all", () => {
    expect(viewResourceMeta()).toEqual({
      ui: {
        csp: {
          connectDomains: [],
          resourceDomains: [],
          frameDomains: [],
          baseUriDomains: [],
        },
      },
    });
  });

  it("marks the view's tools as callable by the app only", () => {
    expect(appOnlyToolMeta()).toEqual({ ui: { visibility: ["app"] } });
  });
});

describe("pageSearchParams", () => {
  const options = { sortable: ["date", "host"] };

  it("keeps the table's columns and the list parameters", () => {
    const params = pageSearchParams(
      "?level=error,warn&host=a&sort=date.desc&cursor=1&direction=next&size=50",
      schema,
      options,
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

  it("drops anything else, including uuid and live", () => {
    const params = pageSearchParams(
      "?host=a&tenant=b&__proto__=c&uuid=1&live=true",
      schema,
      options,
    );
    expect([...params.keys()]).toEqual(["host"]);
  });

  it("drops column values the table could not have sent", () => {
    const params = pageSearchParams(
      "?level=error,drop-table&date=abc",
      schema,
      options,
    );
    expect(Object.fromEntries(params)).toEqual({ level: "error" });
  });

  it("keeps a sort only on a sortable column", () => {
    expect(
      pageSearchParams("?sort=level.desc", schema, options).has("sort"),
    ).toBe(false);
    expect(pageSearchParams("?sort=host", schema, options).get("sort")).toBe(
      "host.asc",
    );
  });

  it("never splits the sort of a single-sort table", () => {
    expect(
      pageSearchParams("?sort=date.desc,host.asc", schema, options).has("sort"),
    ).toBe(false);
  });

  it("keeps the sortable entries of a list on a multi-sort table", () => {
    const multi = { ...schema, sort: field.multiSort() };
    expect(
      pageSearchParams("?sort=date.desc,level.asc,host", multi, options).get(
        "sort",
      ),
    ).toBe("date.desc,host.asc");
    expect(
      pageSearchParams("?sort=date.desc", multi, options).get("sort"),
    ).toBe("date.desc");
    expect(
      pageSearchParams("?sort=level.desc", multi, options).has("sort"),
    ).toBe(false);
  });

  it("keeps a size only when it is a positive integer", () => {
    for (const size of ["0", "-1", "1.5", "abc", "10000000"]) {
      expect(
        pageSearchParams(`?size=${size}`, schema, options).has("size"),
      ).toBe(false);
    }
  });

  it("keeps a direction only when it is next or prev", () => {
    expect(
      pageSearchParams("?direction=prev", schema, options).get("direction"),
    ).toBe("prev");
    expect(
      pageSearchParams("?direction=sideways", schema, options).has("direction"),
    ).toBe(false);
  });

  it("passes the cursor through untouched", () => {
    expect(
      pageSearchParams("?cursor=eyJpZCI6MX0=", schema, options).get("cursor"),
    ).toBe("eyJpZCI6MX0=");
  });

  it("reads a query string with or without the leading ?", () => {
    expect(pageSearchParams("host=a", schema, options).get("host")).toBe("a");
    expect([...pageSearchParams("", schema, options)]).toEqual([]);
  });

  it("keeps the last value of a repeated key", () => {
    expect(
      pageSearchParams("?host=a&host=b", schema, options).getAll("host"),
    ).toEqual(["b"]);
  });

  it("refuses an overlong request", () => {
    expect(() =>
      pageSearchParams(`?host=${"x".repeat(5000)}`, schema, options),
    ).toThrow(TablePageError);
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

  it("drops a fragment instead of writing the query into it", () => {
    expect(pageUrl("https://api.example.com/rows?t=1#top", params)).toBe(
      "https://api.example.com/rows?t=1&host=a",
    );
    expect(pageUrl("/rows#top", new URLSearchParams())).toBe("/rows");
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
