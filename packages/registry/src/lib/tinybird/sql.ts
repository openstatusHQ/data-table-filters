/**
 * ClickHouse SQL text, built so that nothing from a request can change its
 * structure.
 *
 * Tinybird's Query API takes one SQL string. Its template parameters are not
 * a way out: a `String` parameter comes back with every `%` escaped (`50%`
 * arrives as `50\%`), so an exact match on such a value silently fails. So
 * values are written into the SQL here, each in a form that cannot leave its
 * literal:
 *
 * - a string as `unhex('…')`, its UTF-8 bytes in hex: only `0-9a-f` sits
 *   between the quotes (a lone surrogate becomes U+FFFD);
 * - a number as JavaScript prints it, ±Infinity as `inf` / `-inf`, never NaN;
 * - a boolean as `true` / `false`;
 * - an instant as epoch milliseconds, an integer.
 *
 * Column names come from the handler's configuration, never from a request,
 * and are still checked before they are quoted.
 */

declare const sqlBrand: unique symbol;

/**
 * A piece of SQL. Branded, so a plain `{ sql }` object does not type-check:
 * only this module makes one, from a literal, an identifier or a constant.
 */
export type Sql = { readonly sql: string; readonly [sqlBrand]: true };

function raw(text: string): Sql {
  return { sql: text } as Sql;
}

/** Constant SQL written in this codebase. Never pass request data here. */
export function sqlConst(text: string): Sql {
  return raw(text);
}

/** Join pieces with a separator. */
export function joinSql(parts: readonly Sql[], separator: string): Sql {
  return raw(parts.map((part) => part.sql).join(separator));
}

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.]*$/;

/**
 * A column or table name, backtick-quoted. Letters, digits, `_` and `.`
 * (a nested column), starting with a letter or `_`.
 */
export function identifier(name: string): Sql {
  if (!IDENTIFIER.test(name)) {
    throw new Error(
      `Not a valid ClickHouse identifier: ${JSON.stringify(name)}. Use letters, digits, "_" and ".", starting with a letter or "_".`,
    );
  }
  return raw(`\`${name}\``);
}

/**
 * The UTF-8 bytes of `value` as hex. A lone surrogate (not valid UTF-16)
 * becomes U+FFFD, as it would in any UTF-8 the server receives.
 */
function hex(value: string): string {
  let out = "";
  for (const byte of new TextEncoder().encode(value)) {
    out += byte.toString(16).padStart(2, "0");
  }
  return out;
}

/** A string value: `unhex('…')`. */
export function stringLiteral(value: string): Sql {
  return raw(`unhex('${hex(value)}')`);
}

/** A number; ±Infinity as `inf` / `-inf`. NaN throws. */
export function numberLiteral(value: number): Sql {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new TypeError(`Not a number: ${String(value)}`);
  }
  // `?latency=Infinity` parses to a number the filters accept. ClickHouse
  // compares `inf` with every numeric type, so an open bound stays open.
  if (value === Infinity) return raw("inf");
  if (value === -Infinity) return raw("-inf");
  return raw(String(value));
}

/** An instant at millisecond precision, in UTC. */
export function dateLiteral(value: Date): Sql {
  const ms = value instanceof Date ? value.getTime() : Number.NaN;
  if (!Number.isInteger(ms)) {
    throw new TypeError("Not a valid date");
  }
  return raw(`fromUnixTimestamp64Milli(toInt64(${ms}), 'UTC')`);
}

/** Any filter value. */
export function literal(value: string | number | boolean | Date): Sql {
  if (typeof value === "string") return stringLiteral(value);
  if (typeof value === "number") return numberLiteral(value);
  if (typeof value === "boolean") return raw(value ? "true" : "false");
  if (value instanceof Date) return dateLiteral(value);
  throw new TypeError(`Unsupported value: ${typeof value}`);
}

/** `a AND b AND …`, each part parenthesized; `undefined` when empty. */
export function and(parts: readonly Sql[]): Sql | undefined {
  if (parts.length === 0) return undefined;
  return raw(parts.map((part) => `(${part.sql})`).join(" AND "));
}

/** ` WHERE …`, or nothing. */
export function where(condition: Sql | undefined): Sql {
  return raw(condition ? ` WHERE ${condition.sql}` : "");
}
