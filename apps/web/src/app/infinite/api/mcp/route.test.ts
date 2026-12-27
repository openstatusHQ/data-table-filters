import { describe, expect, it } from "vitest";
import { POST } from "./route";

/**
 * `POST /infinite/api/mcp`: the demo's `query_table` over the in-memory logs.
 *
 * These cover what the route adds on top of the block: which columns `sort`
 * may name, the `nextCursor` it hands out, and the page size under a sort.
 */

async function query(args: Record<string, unknown>) {
  const response = await POST(
    new Request("http://localhost/infinite/api/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "query_table", arguments: args },
      }),
    }),
  );
  const body = await response.json();
  const text: string = body.result.content[0].text;
  return { isError: body.result.isError === true, text };
}

async function rows(args: Record<string, unknown>) {
  const { text } = await query(args);
  return JSON.parse(text) as {
    rows: { uuid: string; date: string; latency: number }[];
    total: number;
    nextCursor?: number | null;
  };
}

describe("POST /infinite/api/mcp", () => {
  it("pages the default order with nextCursor, without repeating a row", async () => {
    const first = await rows({ filters: { size: 5 } });
    expect(typeof first.nextCursor).toBe("number");

    const second = await rows({
      filters: { size: 5, cursor: first.nextCursor },
    });
    const seen = new Set(first.rows.map((row) => row.uuid));
    expect(second.rows.length).toBeGreaterThan(0);
    expect(second.rows.some((row) => seen.has(row.uuid))).toBe(false);
    // Newest first: the second page starts below the first.
    expect(Date.parse(second.rows[0].date)).toBeLessThan(
      Date.parse(first.rows.at(-1)!.date),
    );
  });

  it("answers null on the last page", async () => {
    const { total } = await rows({ filters: { size: 1 } });
    // `total` also counts the demo's live rows dated in the future, which a
    // page never holds, so one request of that size reaches the end.
    const all = await rows({ filters: { size: total } });
    expect(all.rows.length).toBeGreaterThan(0);
    expect(all.nextCursor).toBeNull();

    // And the cursor chain ends there: nothing is older than the last row.
    const oldest = Date.parse(all.rows.at(-1)!.date);
    const after = await rows({ filters: { size: 5, cursor: oldest } });
    expect(after.rows).toHaveLength(0);
    expect(after.nextCursor).toBeNull();
  });

  // Regression: under a sort the page grew by every row that shared the last
  // row's date (`size: 2` returned 7), and a date cursor would have paged
  // the sorted list wrongly.
  it("returns exactly `size` rows under a sort, and offers no cursor", async () => {
    const result = await rows({
      filters: { size: 2, sort: { id: "latency", desc: true } },
    });
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].latency).toBeGreaterThanOrEqual(
      result.rows[1].latency,
    );
    expect(result).not.toHaveProperty("nextCursor");
  });

  // A date cursor only pages forward through the default order. Paging
  // backwards has no next page to point at, and `null` would say "last page".
  it("offers no cursor when paging backwards", async () => {
    const first = await rows({ filters: { size: 5 } });
    const second = await rows({
      filters: { size: 5, cursor: first.nextCursor },
    });
    // Everything newer than the second page's first row: the first page.
    const cursor = Date.parse(second.rows[0].date);
    const result = await rows({ filters: { direction: "prev", cursor } });
    expect(result.rows.length).toBeGreaterThanOrEqual(first.rows.length);
    expect(result.rows.every((row) => Date.parse(row.date) > cursor)).toBe(
      true,
    );
    expect(result).not.toHaveProperty("nextCursor");
  });

  // Regression: an unknown sort column was accepted and the rows came back
  // in the default order.
  it("refuses a sort on a column the table does not sort by", async () => {
    const { isError, text } = await query({
      filters: { sort: { id: "nonexistent", desc: true } },
    });
    expect(isError).toBe(true);
    expect(text).toContain("Sortable columns: ");
    expect(text).toContain("latency");
  });

  it("answers a bare value on a list column with what the column takes", async () => {
    const { isError, text } = await query({ filters: { level: "error" } });
    expect(isError).toBe(true);
    expect(text).toContain("Expected a list of: success, warning, error");
  });
});
