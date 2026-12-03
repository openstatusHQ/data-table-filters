/**
 * A Tinybird Local container for the integration suites.
 *
 * Set `TINYBIRD_URL` (e.g. `http://localhost:7181`) to run them; the token
 * comes from `TINYBIRD_TOKEN` or the container's own `/tokens` endpoint.
 * Without `TINYBIRD_URL` the suites skip, like the Postgres ones without
 * `DATABASE_URL`. CI runs them against a `tinybirdco/tinybird-local` service.
 *
 *   docker run -d -p 7181:7181 tinybirdco/tinybird-local:latest
 *   TINYBIRD_URL=http://localhost:7181 pnpm --filter @dtf/registry test tinybird
 */

export const tinybirdUrl = process.env.TINYBIRD_URL?.replace(/\/+$/, "");
export const hasTinybird = Boolean(tinybirdUrl);

export async function localToken(): Promise<string> {
  if (process.env.TINYBIRD_TOKEN) return process.env.TINYBIRD_TOKEN;
  const response = await fetch(`${tinybirdUrl}/tokens`);
  await check(response, `GET ${tinybirdUrl}/tokens`);
  const tokens = (await response.json()) as { workspace_admin_token?: string };
  if (!tokens.workspace_admin_token) {
    throw new Error(`GET ${tinybirdUrl}/tokens returned no admin token`);
  }
  return tokens.workspace_admin_token;
}

async function check(response: Response, what: string): Promise<void> {
  if (!response.ok) {
    throw new Error(
      `${what}: HTTP ${response.status} ${await response.text()}`,
    );
  }
}

/**
 * Deploy datasources (Tinybird Local only takes them as a build), then
 * replace their rows. Every datasource the suites use goes in one build:
 * a build replaces the project, so a second one would drop the first's.
 */
export async function deploy(
  token: string,
  datasources: Record<string, string>,
): Promise<void> {
  const form = new FormData();
  for (const [name, content] of Object.entries(datasources)) {
    form.append(
      "data_project://",
      new Blob([content], { type: "text/plain" }),
      `${name}.datasource`,
    );
  }
  const response = await fetch(`${tinybirdUrl}/v1/build`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}` },
    body: form,
  });
  await check(response, "build");
  const body = (await response.json()) as { result?: string; errors?: unknown };
  if (body.result !== "success") {
    throw new Error(`build failed: ${JSON.stringify(body)}`);
  }
}

export async function replaceRows(
  token: string,
  name: string,
  rows: readonly Record<string, unknown>[],
): Promise<void> {
  const auth = { authorization: `Bearer ${token}` };
  await check(
    await fetch(`${tinybirdUrl}/v0/datasources/${name}/truncate`, {
      method: "POST",
      headers: auth,
    }),
    "truncate",
  );
  if (rows.length === 0) return;
  const response = await fetch(
    `${tinybirdUrl}/v0/events?name=${name}&wait=true`,
    {
      method: "POST",
      headers: auth,
      body: rows.map((row) => JSON.stringify(row)).join("\n"),
    },
  );
  await check(response, "ingest");
  const result = (await response.json()) as {
    successful_rows: number;
    quarantined_rows: number;
  };
  if (result.quarantined_rows > 0 || result.successful_rows !== rows.length) {
    throw new Error(`ingest: ${JSON.stringify(result)}`);
  }
}

/** `2024-01-15 10:30:00.123`, the UTC form the Events API parses. */
export function utc(date: Date): string {
  return date.toISOString().replace("T", " ").replace("Z", "");
}
