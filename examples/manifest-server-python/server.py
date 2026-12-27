#!/usr/bin/env python3
"""A reference table endpoint in Python, standard library only.

Serves a table manifest and a list endpoint that the data-table-filters React
client (`<DataTableRemote />`) renders without any TypeScript on the server:

    GET /api/orders/schema   the manifest (plain JSON, ETag revalidation)
    GET /api/orders          one page of rows (plain JSON, not SuperJSON)

The data is an in-memory SQLite table seeded deterministically on start.
Every filter, sort, facet and count is computed in SQL with bound parameters;
column keys from the query string are looked up in COLUMNS and never reach the
SQL text.

Run:  python3 server.py [--port 8787] [--host 127.0.0.1] [--api-key KEY]
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hashlib
import hmac
import json
import random
import re
import sqlite3
import sys
import threading
import traceback
from dataclasses import dataclass, field
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, urlsplit

# ── Wire contract constants (packages/registry/src/lib/delimiters.ts) ─────────

ARRAY_DELIMITER = ","  # checkbox: ?status=paid,shipped
SLIDER_DELIMITER = "-"  # slider:   ?amount=100-300 (inclusive)
RANGE_DELIMITER = "-"  # timerange: ?created_at=<ms>-<ms> (inclusive)
SORT_DELIMITER = "."  # sort:     ?sort=amount.desc

# Filter operators (spec 0.1.0): a prefix on the value, `?status=!paid,shipped`,
# `?amount=>=100`. Longest first, so `!=x` is isNot and not `!` of `=x`.
OPERATOR_PREFIXES = [
    ("!=", "isNot"), (">=", "gte"), ("<=", "lte"),
    ("!", "not"), ("=", "is"), (">", "gt"), ("<", "lt"),
]  # fmt: skip
# `?customer=~!ada` is the literal text "!ada" on a column that takes operators.
LITERAL_PREFIX = "~"
COMPARISONS = {"gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
# A comparison takes exactly one number, and anything else is not a filter:
# `?amount=>=100-500` is not `>=100`. The spec does not fix how a number is
# written; this server takes plain decimals (ONE_NUMBER in delimiters.ts),
# where `float` alone would also take "1e3", "+5" and " 5".
ONE_NUMBER = re.compile(r"-?[0-9]+(\.[0-9]+)?")
# What the manifest declares in `capabilities.filterOperators`.
FILTER_OPERATORS = ["not", "is", "isNot", "gt", "gte", "lt", "lte"]

# Reserved request params (contract.ts REQUEST_PARAMS). Never filters.
RESERVED_PARAMS = frozenset({"cursor", "direction", "size", "sort", "uuid", "live"})

DEFAULT_SIZE = 40
MAX_SIZE = 200
UNIX_MS_MIN = 1_000_000_000_000  # 13-digit epoch ms, same test as normalize.ts
# 9999-12-31T23:59:59.999Z, the last instant `datetime` can represent. Anything
# larger is not a date: it would overflow `datetime` and SQLite's INTEGER.
UNIX_MS_MAX = 253_402_300_799_999

BASE_PATH = "/api/orders"
SCHEMA_PATH = f"{BASE_PATH}/schema"

# ── Schema ─────────────────────────────────────────────────────────────────────

STATUSES = ["pending", "paid", "shipped", "delivered", "refunded", "cancelled"]


def _column(
    key: str,
    kind: str,
    label: str,
    display: dict[str, Any],
    filter_: dict[str, Any] | None,
    *,
    sortable: bool = False,
    description: str | None = None,
    hidden: bool = False,
    size: int | None = None,
    **extra: Any,
) -> dict[str, Any]:
    """One column descriptor, with every field `migrateSchemaJSON` reads."""
    column: dict[str, Any] = {
        "key": key,
        "kind": kind,
        "label": label,
        "optional": False,
        "display": display,
        "hidden": hidden,
        "enableHiding": True,
        "hideHeader": False,
        "resizable": False,
        "sortable": sortable,
        "filter": None
        if filter_ is None
        else {"defaultOpen": False, "commandDisabled": False, **filter_},
        "sheet": {},
        "provenance": {"source": "manual"},
        **extra,
    }
    if description:
        column["description"] = description
    if size is not None:
        column["size"] = size
    return column


# The single source of truth. The SQL column name equals the key for every
# column, and a key is only ever used to look up an entry here.
COLUMNS: list[dict[str, Any]] = [
    _column(
        "id",
        "string",
        "Order",
        {"type": "code"},
        None,
        sortable=True,
        description="Order identifier, unique",
        size=110,
    ),
    _column(
        "created_at",
        "timestamp",
        "Created",
        {"type": "timestamp"},
        {"type": "timerange"},
        sortable=True,
        description="When the order was placed (UTC)",
        size=190,
    ),
    _column(
        "status",
        "enum",
        "Status",
        {"type": "badge"},
        {
            "type": "checkbox",
            "defaultOpen": True,
            "options": [{"label": s, "value": s} for s in STATUSES],
        },
        description="Fulfilment state of the order",
        enumValues=STATUSES,
    ),
    _column(
        "amount",
        "number",
        "Amount",
        {"type": "number", "unit": "USD"},
        {"type": "slider", "min": 0, "max": 2000, "unit": "USD"},
        sortable=True,
        description="Order total in US dollars",
    ),
    _column(
        "quantity",
        "number",
        "Qty",
        {"type": "number"},
        {
            "type": "checkbox",
            "options": [{"label": str(n), "value": n} for n in range(1, 6)],
        },
        sortable=True,
        description="Number of items in the order",
    ),
    _column(
        "customer",
        "string",
        "Customer",
        {"type": "text"},
        {"type": "input"},
        sortable=True,
        description="Customer full name",
    ),
    _column(
        "product",
        "string",
        "Product",
        {"type": "text"},
        {"type": "input"},
        description="Free-text product description",
    ),
    _column(
        "express",
        "boolean",
        "Express",
        {"type": "boolean"},
        {
            "type": "checkbox",
            "options": [
                {"label": "Yes", "value": True},
                {"label": "No", "value": False},
            ],
        },
        description="Whether express shipping was chosen",
    ),
]

COLUMNS_BY_KEY: dict[str, dict[str, Any]] = {c["key"]: c for c in COLUMNS}
SORTABLE_KEYS = frozenset(c["key"] for c in COLUMNS if c["sortable"])
PRIMARY_KEY = "id"
DEFAULT_SORT = ("created_at", True)  # (key, desc)

# Columns that need a facet: checkbox wants grouped values, slider wants bounds.
# `input` is free text and `timerange` carries its own bounds (conformance.ts).
FACETED_KEYS = [
    c["key"]
    for c in COLUMNS
    if c["filter"] is not None and c["filter"]["type"] in ("checkbox", "slider")
]


def build_manifest(api_key: str | None) -> dict[str, Any]:
    return {
        "version": "0.1.0",
        "schema": {"version": 1, "columns": COLUMNS},
        "primaryKey": PRIMARY_KEY,
        "rowLabel": "{id} · {customer}",
        "capabilities": {
            "facets": True,
            "facetedColumns": FACETED_KEYS,
            "totalRowCount": True,
            "filterRowCount": True,
            # Not implemented, so declared off rather than faked.
            "chart": False,
            "backwardPagination": False,
            "actions": False,
            "filterOperators": FILTER_OPERATORS,
        },
        "defaults": {
            "sort": {"id": DEFAULT_SORT[0], "desc": DEFAULT_SORT[1]},
            "size": DEFAULT_SIZE,
        },
        "auth": {"type": "bearer"} if api_key else {"type": "none"},
    }


# ── Seed data ──────────────────────────────────────────────────────────────────

FIRST_NAMES = [
    "Ada", "Grace", "Alan", "Linus", "Margaret", "Ken", "Barbara", "Dennis",
    "Frances", "Edsger", "Radia", "Tim", "Hedy", "Donald", "Sophie", "John",
]  # fmt: skip
LAST_NAMES = [
    "Lovelace", "Hopper", "Turing", "Torvalds", "Hamilton", "Thompson",
    "Liskov", "Ritchie", "Allen", "Dijkstra", "Perlman", "Berners-Lee",
    "Lamarr", "Knuth", "Wilson", "McCarthy",
]  # fmt: skip
PRODUCTS = [
    ("Mechanical keyboard", 89.0),
    ("Wireless mouse", 29.0),
    ("USB-C hub", 45.0),
    ("27in monitor", 329.0),
    ("Laptop stand", 39.0),
    ("Noise-cancelling headphones", 249.0),
    ("Webcam 1080p", 69.0),
    ("Desk lamp", 35.0),
    ("Ergonomic chair", 399.0),
    ("Cable organiser", 12.0),
]
VARIANTS = ["black", "white", "graphite", "silver", "blue"]
STATUS_WEIGHTS = [8, 30, 22, 30, 5, 5]

SEED_ROWS = 3000
SEED_ANCHOR_MS = 1_795_996_800_000  # 2026-11-30T00:00:00Z, fixed for determinism
SEED_SPAN_S = 60 * 24 * 3600  # 60 days back from the anchor


def seed(conn: sqlite3.Connection, rows: int = SEED_ROWS, seed_value: int = 42) -> None:
    conn.execute(
        """
        CREATE TABLE orders (
            id         TEXT    PRIMARY KEY,
            created_at INTEGER NOT NULL,  -- epoch ms, UTC
            status     TEXT    NOT NULL,
            amount     REAL    NOT NULL,
            quantity   INTEGER NOT NULL,
            customer   TEXT    NOT NULL,
            product    TEXT    NOT NULL,
            express    INTEGER NOT NULL   -- 0 / 1
        )
        """
    )
    rng = random.Random(seed_value)
    records = []
    previous_ts = SEED_ANCHOR_MS
    for i in range(1, rows + 1):
        # Every 25th order shares its timestamp with the one before it, so ties
        # on the sort column are real and the tiebreak is exercised.
        if i % 25 == 0:
            ts = previous_ts
        else:
            ts = SEED_ANCHOR_MS - rng.randint(0, SEED_SPAN_S) * 1000
        previous_ts = ts
        name, price = rng.choice(PRODUCTS)
        quantity = rng.choices([1, 2, 3, 4, 5], weights=[50, 25, 12, 8, 5])[0]
        records.append(
            (
                f"ord_{i:05d}",
                ts,
                rng.choices(STATUSES, weights=STATUS_WEIGHTS)[0],
                round(price * quantity * rng.uniform(0.85, 1.0), 2),
                quantity,
                f"{rng.choice(FIRST_NAMES)} {rng.choice(LAST_NAMES)}",
                f"{name} ({rng.choice(VARIANTS)})",
                1 if rng.random() < 0.2 else 0,
            )
        )
    conn.executemany("INSERT INTO orders VALUES (?, ?, ?, ?, ?, ?, ?, ?)", records)
    conn.execute("CREATE INDEX orders_created_at ON orders (created_at, id)")
    conn.execute("CREATE INDEX orders_status ON orders (status)")
    conn.commit()


# ── Request parsing ────────────────────────────────────────────────────────────


class BadRequest(Exception):
    pass


@dataclass
class Condition:
    key: str
    filter_type: str
    sql: str
    params: list[Any] = field(default_factory=list)


def _as_number(text: str) -> float | None:
    try:
        value = float(text)
    except ValueError:
        return None
    return value if value == value and value not in (float("inf"), float("-inf")) else None


def _is_ascii_digits(text: str) -> bool:
    # `str.isdigit` alone accepts "²" and other non-ASCII digits that `int`
    # then refuses.
    return text.isascii() and text.isdigit()


def _as_epoch_ms(text: str) -> int | None:
    # Only epoch milliseconds: an ISO date contains "-", the range delimiter,
    # so it cannot be written into this parameter anyway. A value outside the
    # dates `datetime` can represent is ignored like any other garbage.
    if _is_ascii_digits(text) and len(text) <= len(str(UNIX_MS_MAX)):
        value = int(text)
        return value if UNIX_MS_MIN <= value <= UNIX_MS_MAX else None
    return None


def _day_bounds_utc(ms: int) -> tuple[int, int]:
    day = datetime.fromtimestamp(ms / 1000, tz=timezone.utc).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    start = int(day.timestamp() * 1000)
    return start, start + 86_400_000 - 1


def operators_for(filter_type: str, kind: str) -> frozenset[str]:
    """The operators a filter type takes (filterOperatorsFor in normalize.ts)."""
    if filter_type == "checkbox":
        return frozenset({"not"})
    if filter_type == "input":
        if kind == "number":
            return frozenset({"not", "gt", "gte", "lt", "lte"})
        return frozenset({"not", "is", "isNot"})
    if filter_type == "slider":
        return frozenset({"gt", "gte", "lt", "lte"})
    return frozenset()  # timerange


def split_operator(raw: str) -> tuple[str | None, str]:
    """`">=100"` -> ("gte", "100"); no prefix -> (None, raw). A `~` after the
    prefix (or first, without one) marks the rest as literal and is dropped."""
    operator = None
    for prefix, name in OPERATOR_PREFIXES:
        if raw.startswith(prefix):
            operator, raw = name, raw[len(prefix) :]
            break
    if raw.startswith(LITERAL_PREFIX):
        raw = raw[len(LITERAL_PREFIX) :]
    return operator, raw


def parse_filter(key: str, raw: str) -> Condition | None:
    """Turn one query param into a SQL condition, or None when inactive.

    `key` has already been checked against COLUMNS, and `column` below is the
    only thing that names a SQL identifier.
    """
    column = COLUMNS_BY_KEY[key]
    filter_type = column["filter"]["type"]
    kind = column["kind"]
    ident = f'"{column["key"]}"'

    allowed = operators_for(filter_type, kind)
    if not allowed:
        # No operators on this filter type: the value is read as it always was.
        return _plain_filter(column, raw)

    operator, value = split_operator(raw)
    if operator is None:
        return _plain_filter(column, value)
    # An operator this filter type does not take is not a filter, and neither
    # is one with nothing after it.
    if operator not in allowed or value == "":
        return None

    if operator in COMPARISONS:
        number = _as_number(value) if ONE_NUMBER.fullmatch(value) else None
        if number is None:
            return None
        return Condition(key, filter_type, f"{ident} {COMPARISONS[operator]} ?", [number])

    if operator in ("is", "isNot"):
        plain: Condition | None = Condition(key, filter_type, f"{ident} = ?", [value])
    else:
        plain = _plain_filter(column, value)
    if plain is None or operator == "is":
        return plain
    # The exact complement: a NULL cell makes the condition NULL, and NOT NULL
    # would drop the row. `ifnull(..., 0)` reads "unknown" as "does not match".
    return Condition(key, filter_type, f"NOT ifnull(({plain.sql}), 0)", plain.params)


def _plain_filter(column: dict[str, Any], raw: str) -> Condition | None:
    """A value without an operator, as in spec 0.0.x."""
    key = column["key"]
    filter_type = column["filter"]["type"]
    kind = column["kind"]
    ident = f'"{key}"'

    if raw == "":
        return None

    if filter_type == "input":
        if kind == "number":
            number = _as_number(raw)
            return None if number is None else Condition(key, "input", f"{ident} = ?", [number])
        # Case-insensitive substring, like the client's `substring` op. `instr`
        # rather than LIKE so `%` and `_` in the text are literal.
        return Condition(key, "input", f"instr(lower({ident}), lower(?)) > 0", [raw])

    if filter_type == "checkbox":
        members = [m for m in raw.split(ARRAY_DELIMITER) if m != ""]
        values: list[Any] = []
        for member in members:
            if kind == "number":
                number = _as_number(member)
                if number is not None:
                    values.append(number)
            elif kind == "boolean":
                if member in ("true", "false"):
                    values.append(1 if member == "true" else 0)
            else:
                values.append(member)
        if not values:
            return None
        placeholders = ", ".join("?" for _ in values)
        return Condition(key, "checkbox", f"{ident} IN ({placeholders})", values)

    if filter_type == "slider":
        numbers = [n for n in (_as_number(p) for p in raw.split(SLIDER_DELIMITER)) if n is not None]
        if not numbers:
            return None
        low, high = numbers[0], numbers[1] if len(numbers) > 1 else numbers[0]
        return Condition(
            key, "slider", f"{ident} BETWEEN ? AND ?", [min(low, high), max(low, high)]
        )

    if filter_type == "timerange":
        stamps = [s for s in (_as_epoch_ms(p) for p in raw.split(RANGE_DELIMITER)) if s is not None]
        if not stamps:
            return None
        if len(stamps) == 1:
            # One date means "that whole day" (normalize.ts). The client uses
            # the browser's local day; a server has no such thing, so UTC.
            low, high = _day_bounds_utc(stamps[0])
        else:
            low, high = min(stamps[0], stamps[1]), max(stamps[0], stamps[1])
        return Condition(key, "timerange", f"{ident} BETWEEN ? AND ?", [low, high])

    return None


def parse_sort(raw: str | None) -> tuple[str, bool]:
    if not raw:
        return DEFAULT_SORT
    # rpartition: a dotted column key ("timing.dns") keeps its dots.
    key, _, direction = raw.rpartition(SORT_DELIMITER)
    if key not in SORTABLE_KEYS or direction not in ("asc", "desc"):
        return DEFAULT_SORT
    return key, direction == "desc"


def parse_size(raw: str | None) -> int:
    # At most one leading minus: `lstrip` let "--1" through to `int`, which
    # raised. A negative size clamps to 1 like any other small one.
    if raw is None or not _is_ascii_digits(raw.removeprefix("-")):
        return DEFAULT_SIZE
    # `int` refuses more than 4300 digits, so clamp a long one before it gets
    # there: past MAX_SIZE's length it is out of range either way.
    digits = raw.removeprefix("-").lstrip("0") or "0"
    if len(digits) > len(str(MAX_SIZE)):
        return 1 if raw.startswith("-") else MAX_SIZE
    value = -int(digits) if raw.startswith("-") else int(digits)
    return max(1, min(MAX_SIZE, value))


def encode_cursor(sort_key: str, desc: bool, value: Any, row_id: str) -> str:
    payload = json.dumps([sort_key, desc, value, row_id], separators=(",", ":"))
    return "k" + base64.urlsafe_b64encode(payload.encode()).decode().rstrip("=")


def decode_cursor(token: str, sort_key: str, desc: bool) -> tuple[Any, str]:
    try:
        if not token.startswith("k"):
            raise ValueError
        body = token[1:]
        payload = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        cursor_key, cursor_desc, value, row_id = payload
    except (ValueError, binascii.Error, TypeError, json.JSONDecodeError) as error:
        raise BadRequest("malformed cursor") from error
    if cursor_key != sort_key or cursor_desc != desc or not isinstance(row_id, str):
        raise BadRequest("cursor does not belong to the current sort")
    if not isinstance(value, (int, float, str)) or isinstance(value, bool):
        raise BadRequest("malformed cursor")
    if isinstance(value, int) and not -(2**63) <= value < 2**63:
        # SQLite's INTEGER is 64-bit; a bigger value cannot be bound.
        raise BadRequest("malformed cursor")
    return value, row_id


# ── Query ──────────────────────────────────────────────────────────────────────


def _where(conditions: list[Condition]) -> tuple[str, list[Any]]:
    if not conditions:
        return "", []
    return "WHERE " + " AND ".join(f"({c.sql})" for c in conditions), [
        p for c in conditions for p in c.params
    ]


def _and(where: str, clause: str) -> str:
    return f"{where} AND ({clause})" if where else f"WHERE {clause}"


def to_wire(row: sqlite3.Row) -> dict[str, Any]:
    ms = row["created_at"]
    stamp = datetime.fromtimestamp(ms // 1000, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S")
    return {
        "id": row["id"],
        "created_at": f"{stamp}.{ms % 1000:03d}Z",
        "status": row["status"],
        "amount": row["amount"],
        "quantity": row["quantity"],
        "customer": row["customer"],
        "product": row["product"],
        "express": bool(row["express"]),
    }


class Store:
    def __init__(self, rows: int = SEED_ROWS) -> None:
        self.conn = sqlite3.connect(":memory:", check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.lock = threading.Lock()
        seed(self.conn, rows)

    def list(self, query: dict[str, str]) -> dict[str, Any]:
        with self.lock:
            return self._list(query)

    def _list(self, query: dict[str, str]) -> dict[str, Any]:
        conditions: list[Condition] = []
        for key, raw in query.items():
            # Reserved params are not filters; unknown keys and columns without
            # a filter are ignored, never interpolated.
            if key in RESERVED_PARAMS or key not in COLUMNS_BY_KEY:
                continue
            if COLUMNS_BY_KEY[key]["filter"] is None:
                continue
            condition = parse_filter(key, raw)
            if condition:
                conditions.append(condition)

        sort_key, desc = parse_sort(query.get("sort"))
        size = parse_size(query.get("size"))

        # Pass 2 (everything but sliders) bounds the sliders so dragging one
        # does not collapse its own range; pass 3 (everything) drives the rows,
        # the counts and the checkbox facets. (06-data-layer.mdx)
        pass2 = [c for c in conditions if c.filter_type != "slider"]
        where3, params3 = _where(conditions)
        where2, params2 = _where(pass2)

        cursor = query.get("cursor")
        direction = query.get("direction")
        if direction == "prev":
            raise BadRequest("backward pagination is not supported (backwardPagination: false)")

        if cursor and _is_ascii_digits(cursor):
            # Leading zeros do not count against the length guard, which keeps
            # `int` away from thousands of digits. Beyond the last
            # representable date it cannot be bound to SQLite.
            digits = cursor.lstrip("0") or "0"
            if len(digits) > len(str(UNIX_MS_MAX)) or int(digits) > UNIX_MS_MAX:
                raise BadRequest("malformed cursor")
            page, next_cursor = self._timestamp_page(where3, params3, sort_key, desc, int(digits), size)
        else:
            page, next_cursor = self._keyset_page(where3, params3, sort_key, desc, cursor or None, size)

        total = self.conn.execute("SELECT COUNT(*) FROM orders").fetchone()[0]
        filtered = self.conn.execute(f"SELECT COUNT(*) FROM orders {where3}", params3).fetchone()[0]

        return {
            "data": [to_wire(r) for r in page],
            "meta": {
                "totalRowCount": total,
                "filterRowCount": filtered,
                "facets": self._facets(where2, params2, where3, params3),
            },
            "nextCursor": next_cursor,
            "prevCursor": None,
        }

    def _keyset_page(
        self,
        where: str,
        params: list[Any],
        sort_key: str,
        desc: bool,
        cursor: str | None,
        size: int,
    ) -> tuple[list[sqlite3.Row], str | None]:
        """Keyset over (sort column, id): an opaque cursor, a true global sort."""
        direction = "DESC" if desc else "ASC"
        col = f'"{sort_key}"'
        order = f"ORDER BY {col} {direction}, id {direction}"
        params = list(params)
        if cursor is not None:
            value, row_id = decode_cursor(cursor, sort_key, desc)
            where = _and(where, f"({col}, id) {'<' if desc else '>'} (?, ?)")
            params += [value, row_id]
        rows = self.conn.execute(
            f"SELECT * FROM orders {where} {order} LIMIT ?", [*params, size + 1]
        ).fetchall()
        page = rows[:size]
        if len(rows) <= size or not page:
            return page, None
        last = page[-1]
        return page, encode_cursor(sort_key, desc, last[sort_key], last["id"])

    def _timestamp_page(
        self,
        where: str,
        params: list[Any],
        sort_key: str,
        desc: bool,
        cursor: int,
        size: int,
    ) -> tuple[list[sqlite3.Row], int | None]:
        """The default client strategy: `cursor` is epoch ms on `created_at`.

        `timestampCursorPagination` (the DataTableRemote default) sends
        `cursor=<Date.now()>&direction=next` and expects a numeric nextCursor.
        Rows are ordered by created_at first and the requested sort only breaks
        ties, as `createDrizzleHandler` does. The next page is read with a strict
        `<`, so a group sharing one timestamp is never split across pages.
        """
        secondary = ""
        if sort_key != "created_at":
            secondary = f', "{sort_key}" {"DESC" if desc else "ASC"}'
        order = f"ORDER BY created_at DESC{secondary}, id DESC"
        where = _and(where, "created_at < ?")
        params = [*params, cursor]
        rows = self.conn.execute(
            f"SELECT * FROM orders {where} {order} LIMIT ?", [*params, size + 1]
        ).fetchall()
        if len(rows) <= size:
            return rows, None
        boundary = rows[size]["created_at"]
        page = rows[:size]
        while page and page[-1]["created_at"] == boundary:
            page.pop()
        if not page:
            # One timestamp spans the whole page: return the group whole.
            page = self.conn.execute(
                f"SELECT * FROM orders {_and(where, 'created_at = ?')} {order}",
                [*params, boundary],
            ).fetchall()
        return page, page[-1]["created_at"]

    def _facets(
        self, where2: str, params2: list[Any], where3: str, params3: list[Any]
    ) -> dict[str, Any]:
        facets: dict[str, Any] = {}
        for key in FACETED_KEYS:
            column = COLUMNS_BY_KEY[key]
            ident = f'"{key}"'
            if column["filter"]["type"] == "slider":
                low, high, count = self.conn.execute(
                    f"SELECT MIN({ident}), MAX({ident}), COUNT(*) FROM orders {where2}", params2
                ).fetchone()
                facet: dict[str, Any] = {"rows": [], "total": count}
                if low is not None:
                    facet["min"], facet["max"] = low, high
                facets[key] = facet
                continue
            grouped = self.conn.execute(
                f"SELECT {ident} AS value, COUNT(*) AS total FROM orders {where3} "
                f"GROUP BY {ident} ORDER BY total DESC, value",
                params3,
            ).fetchall()
            rows = [
                {
                    "value": bool(r["value"]) if column["kind"] == "boolean" else r["value"],
                    "total": r["total"],
                }
                for r in grouped
            ]
            facets[key] = {"rows": rows, "total": sum(r["total"] for r in rows)}
            if column["kind"] == "number" and rows:
                facets[key]["min"] = min(r["value"] for r in rows)
                facets[key]["max"] = max(r["value"] for r in rows)
        return facets


# ── HTTP ───────────────────────────────────────────────────────────────────────

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, If-None-Match",
    "Access-Control-Expose-Headers": "ETag, WWW-Authenticate",
    "Access-Control-Max-Age": "600",
}


class OrdersServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, address: tuple[str, int], api_key: str | None = None, rows: int = SEED_ROWS):
        self.api_key = api_key
        self.store = Store(rows)
        self.manifest = build_manifest(api_key)
        self.manifest_body = json.dumps(self.manifest, separators=(",", ":")).encode()
        digest = hashlib.sha256(self.manifest_body).hexdigest()[:16]
        self.manifest_etag = f'"{digest}"'
        super().__init__(address, Handler)


class Handler(BaseHTTPRequestHandler):
    server: OrdersServer
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        if not getattr(self.server, "quiet", False):
            super().log_message(format, *args)

    def _send(self, status: int, body: Any = None, headers: dict[str, str] | None = None) -> None:
        payload = b"" if body is None else (
            body if isinstance(body, bytes) else json.dumps(body, separators=(",", ":")).encode()
        )
        self.send_response(status)
        for name, value in CORS_HEADERS.items():
            self.send_header(name, value)
        if body is not None:
            self.send_header("Content-Type", "application/json")
        for name, value in (headers or {}).items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if payload and self.command != "HEAD":
            self.wfile.write(payload)

    def _authorized(self) -> bool:
        key = self.server.api_key
        if not key:
            return True
        header = self.headers.get("Authorization", "")
        scheme, _, token = header.partition(" ")
        return scheme.lower() == "bearer" and hmac.compare_digest(
            token.strip().encode(), key.encode()
        )

    def do_OPTIONS(self) -> None:  # noqa: N802
        # A preflight never carries credentials, so it is never authenticated.
        self._send(HTTPStatus.NO_CONTENT)

    def _get(self) -> None:
        url = urlsplit(self.path)
        path = url.path.rstrip("/") or "/"

        if path not in (BASE_PATH, SCHEMA_PATH):
            self._send(HTTPStatus.NOT_FOUND, {"error": "not found"})
            return

        if not self._authorized():
            self._send(
                HTTPStatus.UNAUTHORIZED,
                {"error": "missing or invalid bearer token"},
                {"WWW-Authenticate": 'Bearer realm="orders"'},
            )
            return

        if path == SCHEMA_PATH:
            etag = self.server.manifest_etag
            headers = {"ETag": etag, "Cache-Control": "no-cache"}
            candidates = [
                c.strip().removeprefix("W/") for c in self.headers.get("If-None-Match", "").split(",")
            ]
            if etag in candidates or "*" in candidates:
                self._send(HTTPStatus.NOT_MODIFIED, None, headers)
            else:
                self._send(HTTPStatus.OK, self.server.manifest_body, headers)
            return

        # Last value wins for a repeated param; the client never repeats one.
        query = {k: v[-1] for k, v in parse_qs(url.query, keep_blank_values=True).items()}
        try:
            payload = self.server.store.list(query)
        except BadRequest as error:
            self._send(HTTPStatus.BAD_REQUEST, {"error": str(error)})
            return
        self._send(HTTPStatus.OK, payload, {"Cache-Control": "no-store"})

    def _guarded(self, handle: Any) -> None:
        """Run one request; any unexpected exception becomes a 500 JSON body.

        Without this, `BaseHTTPRequestHandler` drops the connection and the
        client sees a network error rather than a response it can report. The
        exception is logged to stderr; the body never echoes it.
        """
        try:
            handle()
        except Exception:  # noqa: BLE001 — the last line of defence
            self.log_error("unhandled error for %s:\n%s", self.path, traceback.format_exc())
            try:
                self._send(HTTPStatus.INTERNAL_SERVER_ERROR, {"error": "internal server error"})
            except Exception:  # noqa: BLE001 — headers already sent, or socket gone
                self.close_connection = True

    def do_GET(self) -> None:  # noqa: N802
        self._guarded(self._get)

    do_HEAD = do_GET


def make_server(
    host: str = "127.0.0.1", port: int = 8787, api_key: str | None = None, rows: int = SEED_ROWS
) -> OrdersServer:
    return OrdersServer((host, port), api_key=api_key, rows=rows)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--api-key", default=None, help="require Authorization: Bearer <key>")
    args = parser.parse_args(argv)

    server = make_server(args.host, args.port, args.api_key)
    host, port = server.server_address[:2]
    print(f"listening on http://{host}:{port}{SCHEMA_PATH}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    sys.exit(main())
