import { defineFilters, type FilterSpec } from "@dtf/registry/lib/filters";
import { and, sql } from "drizzle-orm";
import { integer, pgTable, text } from "drizzle-orm/pg-core";
import { beforeAll, describe, expect, it } from "vitest";
import { buildWhereConditions } from "../filters";
import type { ColumnMapping } from "../types";
import { createPgliteDb, type PgliteDb } from "./pglite";

/**
 * Filter operators against NULL cells.
 *
 * The conformance corpus has no NULLs (its rows are fully populated), so it
 * cannot tell `NOT (...)` from `(...) IS NOT TRUE`: the two only differ on a
 * NULL cell, where the first drops the row and the second keeps it. `not` is
 * specified as the exact complement — a row without a level is not an `error`
 * row — and the in-memory engine already answers that way.
 */

const rows = pgTable("rows", {
  id: integer("id").primaryKey(),
  level: text("level"),
  name: text("name"),
  port: integer("port"),
  regions: text("regions").array(),
});

const mapping: ColumnMapping = {
  level: rows.level,
  name: rows.name,
  port: rows.port,
  regions: rows.regions,
};

const specs: readonly FilterSpec[] = [
  { key: "level", type: "checkbox", kind: "enum" },
  { key: "name", type: "input", kind: "string" },
  { key: "port", type: "input", kind: "number" },
  { key: "regions", type: "checkbox", kind: "array", itemKind: "string" },
];

const filters = defineFilters(specs);

const data = [
  { id: 1, level: "error", name: "alpha", port: 443, regions: ["ams"] },
  { id: 2, level: "info", name: "beta", port: 80, regions: ["fra"] },
  { id: 3, level: null, name: null, port: null, regions: null },
];

describe("filter operators and NULL cells", () => {
  let db: PgliteDb;

  beforeAll(async () => {
    db = createPgliteDb();
    await db.execute(sql`
      CREATE TABLE rows (
        id integer PRIMARY KEY,
        level text,
        name text,
        port integer,
        regions text[]
      )
    `);
    await db.insert(rows).values(data);
  });

  async function select(values: Record<string, unknown>): Promise<number[]> {
    const conditions = buildWhereConditions(filters, values, mapping);
    const result = await db
      .select({ id: rows.id })
      .from(rows)
      .where(conditions.length > 0 ? and(...conditions) : undefined);
    return result.map((row) => row.id).sort((a, b) => a - b);
  }

  const cases: [string, Record<string, unknown>, number[]][] = [
    ["not oneOf", { level: { operator: "not", value: ["error"] } }, [2, 3]],
    ["not substring", { name: { operator: "not", value: "ALP" } }, [2, 3]],
    ["is", { name: { operator: "is", value: "alpha" } }, [1]],
    ["isNot", { name: { operator: "isNot", value: "alpha" } }, [2, 3]],
    ["not equals", { port: { operator: "not", value: 443 } }, [2, 3]],
    ["not overlaps", { regions: { operator: "not", value: ["ams"] } }, [2, 3]],
    ["gt", { port: { operator: "gt", value: 80 } }, [1]],
    ["gte", { port: { operator: "gte", value: 80 } }, [1, 2]],
    ["lt", { port: { operator: "lt", value: 443 } }, [2]],
    ["lte", { port: { operator: "lte", value: 443 } }, [1, 2]],
  ];

  it.each(cases)(
    "%s agrees with the in-memory engine",
    async (_, values, ids) => {
      expect(await select(values)).toEqual(ids);
      expect(filters.apply(data, values).map((row) => row.id)).toEqual(ids);
    },
  );

  it("combines with a plain filter on another column", async () => {
    const values = {
      level: { operator: "not", value: ["error"] },
      name: "bet",
    };
    expect(await select(values)).toEqual([2]);
  });
});
