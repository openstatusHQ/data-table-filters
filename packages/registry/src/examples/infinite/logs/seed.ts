/**
 * Fill the `logs` datasource with the example's rows:
 *
 *   npx tsx app/example/logs/seed.ts            5,000 rows over the last 7 days
 *   npx tsx app/example/logs/seed.ts --follow   then a new row every second,
 *                                               for live mode to pick up
 *
 * Reads TINYBIRD_URL and TINYBIRD_TOKEN like the route does; with neither set
 * it writes to Tinybird Local.
 */
import { createRows } from "../data";
import { appendRows, TINYBIRD_URL } from "./tinybird";

/** The generator's ids are fixed, so a second run would repeat them. */
function freshId(): string {
  return crypto.randomUUID().replaceAll("-", "");
}

async function main() {
  const rows = createRows().map((row) => ({ ...row, uuid: freshId() }));
  await appendRows(rows);
  console.log(`Appended ${rows.length} rows to ${TINYBIRD_URL}.`);

  if (!process.argv.includes("--follow")) return;
  console.log("Appending a row every second. Ctrl+C to stop.");
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const template = rows[Math.floor(Math.random() * rows.length)]!;
    try {
      await appendRows([{ ...template, uuid: freshId(), date: new Date() }]);
    } catch (error) {
      // One failed append (a restart, a network blip) should not end --follow.
      console.error(error instanceof Error ? error.message : error);
    }
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
