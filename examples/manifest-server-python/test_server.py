"""Tests for server.py. Standard library only: `python3 -m unittest -v`."""

from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import threading
import unittest
from datetime import datetime, timezone
from typing import Any
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import server  # noqa: E402


class ServerCase(unittest.TestCase):
    api_key: str | None = None

    @classmethod
    def setUpClass(cls) -> None:
        cls.srv = server.make_server("127.0.0.1", 0, api_key=cls.api_key)
        cls.srv.quiet = True
        cls.base = f"http://127.0.0.1:{cls.srv.server_address[1]}"
        cls.thread = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.srv.shutdown()
        cls.srv.server_close()

    def request(
        self, path: str, params: dict[str, Any] | None = None, headers: dict[str, str] | None = None,
        method: str = "GET",
    ) -> tuple[int, dict[str, str], Any]:
        url = self.base + path + (f"?{urlencode(params)}" if params else "")
        req = Request(url, headers=headers or {}, method=method)
        try:
            with urlopen(req) as res:
                body = res.read()
                return res.status, dict(res.headers), json.loads(body) if body else None
        except HTTPError as error:
            body = error.read()
            return error.code, dict(error.headers), json.loads(body) if body else None

    def list(self, **params: Any) -> dict[str, Any]:
        status, _, body = self.request("/api/orders", params)
        self.assertEqual(status, 200, body)
        return body

    def sql(self, query: str, params: list[Any] | tuple[Any, ...] = ()) -> list[Any]:
        with self.srv.store.lock:
            return self.srv.store.conn.execute(query, params).fetchall()

    def walk(self, **params: Any) -> list[dict[str, Any]]:
        """Follow nextCursor to the end, the way opaqueCursorPagination does."""
        rows: list[dict[str, Any]] = []
        cursor = None
        for _ in range(1000):
            page = self.list(**params, **({"cursor": cursor} if cursor else {}))
            rows += page["data"]
            cursor = page["nextCursor"]
            if cursor is None:
                return rows
        self.fail("pagination did not terminate")

    def assert_filter(self, params: dict[str, Any], where: str, args: tuple[Any, ...], check) -> None:
        """The filter matches what the same condition matches in SQL."""
        expected = self.sql(f"SELECT COUNT(*) FROM orders WHERE {where}", args)[0][0]
        self.assertGreater(expected, 0, "test data should match something")
        page = self.list(size=200, **params)
        self.assertEqual(page["meta"]["filterRowCount"], expected)
        self.assertEqual(page["meta"]["totalRowCount"], server.SEED_ROWS)
        self.assertTrue(page["data"])
        for row in page["data"]:
            self.assertTrue(check(row), row)


def ms(iso: str) -> int:
    return int(datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000)


class ManifestTest(ServerCase):
    def test_manifest_shape(self) -> None:
        status, headers, manifest = self.request("/api/orders/schema")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/json")
        # 0.1.0 because it declares filter operators. A manifest that declares
        # neither them nor multiSort is sent as 0.0.1, which every client reads.
        self.assertEqual(manifest["version"], "0.1.0")
        self.assertEqual(manifest["schema"]["version"], 1)
        keys = [c["key"] for c in manifest["schema"]["columns"]]
        self.assertEqual(len(keys), len(set(keys)))
        self.assertIn(manifest["primaryKey"], keys)
        self.assertEqual(manifest["auth"], {"type": "none"})
        self.assertEqual(manifest["defaults"]["sort"], {"id": "created_at", "desc": True})

        caps = manifest["capabilities"]
        self.assertEqual(
            {k: caps[k] for k in ("facets", "totalRowCount", "filterRowCount")},
            {"facets": True, "totalRowCount": True, "filterRowCount": True},
        )
        for off in ("chart", "backwardPagination", "actions"):
            self.assertIs(caps[off], False, off)
        self.assertEqual(
            caps["filterOperators"], ["not", "is", "isNot", "gt", "gte", "lt", "lte"]
        )
        self.assertNotIn("chart", manifest)

        required = {
            "key", "kind", "label", "optional", "display", "hidden", "enableHiding",
            "hideHeader", "resizable", "sortable", "filter", "sheet", "provenance",
        }  # fmt: skip
        filter_types = set()
        for column in manifest["schema"]["columns"]:
            self.assertLessEqual(required, column.keys(), column["key"])
            self.assertTrue(column["label"])
            self.assertNotIn(column["key"], server.RESERVED_PARAMS)
            if column["kind"] == "enum":
                self.assertTrue(column["enumValues"])
            if column["filter"]:
                filter_types.add(column["filter"]["type"])
        self.assertEqual(filter_types, {"checkbox", "input", "slider", "timerange"})

    def test_manifest_etag_revalidates(self) -> None:
        _, headers, _ = self.request("/api/orders/schema")
        status, _, body = self.request("/api/orders/schema", headers={"If-None-Match": headers["ETag"]})
        self.assertEqual(status, 304)
        self.assertIsNone(body)

    def test_cors(self) -> None:
        _, headers, _ = self.request("/api/orders", {"size": 1})
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        status, headers, _ = self.request("/api/orders", method="OPTIONS")
        self.assertEqual(status, 204)
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        self.assertIn("Authorization", headers["Access-Control-Allow-Headers"])

    def test_unknown_path_is_404(self) -> None:
        self.assertEqual(self.request("/nope")[0], 404)


class ResponseShapeTest(ServerCase):
    def test_shape_and_counts(self) -> None:
        page = self.list(size=5)
        self.assertEqual(len(page["data"]), 5)
        self.assertIsInstance(page["nextCursor"], str)
        self.assertIsNone(page["prevCursor"])
        self.assertNotIn("chartData", page["meta"])
        self.assertEqual(page["meta"]["totalRowCount"], server.SEED_ROWS)
        self.assertEqual(page["meta"]["filterRowCount"], server.SEED_ROWS)
        row = page["data"][0]
        self.assertEqual(
            set(row), {"id", "created_at", "status", "amount", "quantity", "customer", "product", "express"}
        )
        self.assertRegex(row["created_at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        self.assertIsInstance(row["express"], bool)

    def test_default_size_and_clamp(self) -> None:
        self.assertEqual(len(self.list()["data"]), server.DEFAULT_SIZE)
        self.assertEqual(len(self.list(size=10_000)["data"]), server.MAX_SIZE)
        self.assertEqual(len(self.list(size="abc")["data"]), server.DEFAULT_SIZE)

    def test_malformed_size_is_a_page_not_a_dropped_connection(self) -> None:
        # "--1" got past `lstrip("-")` and made `int` raise; "²" passes
        # `isdigit` and does too.
        for raw in ("--1", "-", "²", "1-", "+-1"):
            self.assertEqual(len(self.list(size=raw)["data"]), server.DEFAULT_SIZE, raw)
        self.assertEqual(len(self.list(size="-1")["data"]), 1)

    def test_size_with_thousands_of_digits_is_clamped(self) -> None:
        # `int` refuses strings over 4300 digits; that was a 500.
        self.assertEqual(len(self.list(size="9" * 5000)["data"]), server.MAX_SIZE)
        self.assertEqual(len(self.list(size="-" + "9" * 5000)["data"]), 1)
        self.assertEqual(len(self.list(size="0" * 5000 + "7")["data"]), 7)

    def test_unknown_and_view_state_params_are_ignored(self) -> None:
        baseline = self.list(size=5)
        for params in (
            {"__dtf_unknown_param": "1"},
            {"uuid": "ord_00001", "live": "true"},
            {"id": "ord_00001"},  # a column without a filter
            {"status; DROP TABLE orders; --": "paid"},
            {"customer\" OR 1=1 --": "x"},
        ):
            self.assertEqual(self.list(size=5, **params), baseline, params)
        self.assertEqual(self.sql("SELECT COUNT(*) FROM orders")[0][0], server.SEED_ROWS)

    def test_injection_in_values_is_bound(self) -> None:
        page = self.list(customer="' OR '1'='1", status="paid') OR ('1'='1")
        self.assertEqual(page["meta"]["filterRowCount"], 0)


class FilterTest(ServerCase):
    def test_checkbox_enum(self) -> None:
        self.assert_filter(
            {"status": "paid,shipped"}, "status IN ('paid','shipped')", (),
            lambda r: r["status"] in ("paid", "shipped"),
        )

    def test_checkbox_enum_unknown_value_matches_nothing(self) -> None:
        self.assertEqual(self.list(status="lost")["meta"]["filterRowCount"], 0)

    def test_checkbox_number(self) -> None:
        self.assert_filter(
            {"quantity": "1,3"}, "quantity IN (1, 3)", (), lambda r: r["quantity"] in (1, 3)
        )

    def test_checkbox_boolean(self) -> None:
        self.assert_filter({"express": "true"}, "express = 1", (), lambda r: r["express"] is True)
        both = self.list(express="true,false")["meta"]["filterRowCount"]
        self.assertEqual(both, server.SEED_ROWS)

    def test_slider_range_inclusive(self) -> None:
        low, high = self.sql("SELECT amount FROM orders ORDER BY amount LIMIT 1 OFFSET 500")[0][0], 500
        self.assert_filter(
            {"amount": f"{low}-{high}"}, "amount BETWEEN ? AND ?", (low, high),
            lambda r: low <= r["amount"] <= high,
        )
        # Reversed bounds are the same range.
        reversed_ = self.list(amount=f"{high}-{low}")["meta"]["filterRowCount"]
        self.assertEqual(reversed_, self.list(amount=f"{low}-{high}")["meta"]["filterRowCount"])

    def test_slider_single_value_is_degenerate_range(self) -> None:
        exact = self.sql("SELECT amount FROM orders LIMIT 1")[0][0]
        self.assert_filter(
            {"amount": str(exact)}, "amount = ?", (exact,), lambda r: r["amount"] == exact
        )

    def test_timerange_two_bounds(self) -> None:
        start, end = ms("2026-11-20T00:00:00Z"), ms("2026-11-25T00:00:00Z")
        self.assert_filter(
            {"created_at": f"{start}-{end}"}, "created_at BETWEEN ? AND ?", (start, end),
            lambda r: start <= ms(r["created_at"]) <= end,
        )

    def test_timerange_single_date_is_whole_utc_day(self) -> None:
        noon = ms("2026-11-20T12:34:56Z")
        start, end = ms("2026-11-20T00:00:00Z"), ms("2026-11-21T00:00:00Z") - 1
        self.assert_filter(
            {"created_at": str(noon)}, "created_at BETWEEN ? AND ?", (start, end),
            lambda r: r["created_at"].startswith("2026-11-20"),
        )

    def test_input_substring_case_insensitive(self) -> None:
        self.assert_filter(
            {"customer": "ADA"}, "lower(customer) LIKE '%ada%'", (),
            lambda r: "ada" in r["customer"].lower(),
        )
        self.assert_filter(
            {"product": "usb-c"}, "lower(product) LIKE '%usb-c%'", (),
            lambda r: "usb-c" in r["product"].lower(),
        )

    def test_input_wildcards_are_literal(self) -> None:
        self.assertEqual(self.list(customer="%")["meta"]["filterRowCount"], 0)
        self.assertEqual(self.list(customer="_")["meta"]["filterRowCount"], 0)

    def test_filters_combine_with_and(self) -> None:
        self.assert_filter(
            {"status": "delivered", "express": "true", "amount": "50-400"},
            "status = 'delivered' AND express = 1 AND amount BETWEEN 50 AND 400", (),
            lambda r: r["status"] == "delivered" and r["express"] and 50 <= r["amount"] <= 400,
        )

    def test_blank_and_garbage_values_are_inactive(self) -> None:
        for params in ({"status": ""}, {"amount": "abc"}, {"created_at": "yesterday"}, {"express": "maybe"}):
            self.assertEqual(self.list(**params)["meta"]["filterRowCount"], server.SEED_ROWS, params)

    def test_out_of_range_epoch_is_ignored_not_a_crash(self) -> None:
        huge = "9" * 30
        for value in (
            huge,  # overflowed `datetime.fromtimestamp`
            "99999999999999999",  # past year 9999
            f"{huge}-{huge}",  # overflowed SQLite's INTEGER
            "²²²²²²²²²²²²²",  # `isdigit` but not `int`-able
        ):
            self.assertEqual(
                self.list(created_at=value)["meta"]["filterRowCount"], server.SEED_ROWS, value
            )
        # A huge bound beside a real one leaves the real one as a single day.
        day = ms("2026-11-01T12:00:00Z")
        self.assertEqual(
            self.list(created_at=f"{day}-{huge}")["meta"]["filterRowCount"],
            self.list(created_at=str(day))["meta"]["filterRowCount"],
        )
        self.assertEqual(
            server._as_epoch_ms(str(server.UNIX_MS_MAX)), server.UNIX_MS_MAX
        )
        self.assertIsNone(server._as_epoch_ms(str(server.UNIX_MS_MAX + 1)))


class OperatorTest(ServerCase):
    """Filter operators (spec 0.1.0): a prefix on the value."""

    def count(self, **params: Any) -> int:
        return self.list(**params)["meta"]["filterRowCount"]

    def test_not_checkbox_is_the_complement(self) -> None:
        self.assert_filter(
            {"status": "!paid,shipped"}, "status NOT IN ('paid','shipped')", (),
            lambda r: r["status"] not in ("paid", "shipped"),
        )
        self.assertEqual(
            self.count(status="paid,shipped") + self.count(status="!paid,shipped"),
            server.SEED_ROWS,
        )
        self.assert_filter(
            {"quantity": "!1,3"}, "quantity NOT IN (1, 3)", (), lambda r: r["quantity"] not in (1, 3)
        )
        self.assert_filter({"express": "!true"}, "express = 0", (), lambda r: r["express"] is False)

    def test_not_input_is_does_not_contain(self) -> None:
        self.assert_filter(
            {"customer": "!ADA"}, "lower(customer) NOT LIKE '%ada%'", (),
            lambda r: "ada" not in r["customer"].lower(),
        )

    def test_is_and_is_not_are_exact(self) -> None:
        name = self.sql("SELECT customer FROM orders LIMIT 1")[0][0]
        self.assert_filter(
            {"customer": f"={name}"}, "customer = ?", (name,), lambda r: r["customer"] == name
        )
        self.assert_filter(
            {"customer": f"!={name}"}, "customer <> ?", (name,), lambda r: r["customer"] != name
        )
        # Exact, not a substring: part of a name equals no name.
        self.assertEqual(self.count(customer=f"={name[:3]}"), 0)

    def test_comparisons_on_a_slider(self) -> None:
        bound = self.sql("SELECT amount FROM orders ORDER BY amount LIMIT 1 OFFSET 1500")[0][0]
        for prefix, sql, check in (
            (">", "amount > ?", lambda r: r["amount"] > bound),
            (">=", "amount >= ?", lambda r: r["amount"] >= bound),
            ("<", "amount < ?", lambda r: r["amount"] < bound),
            ("<=", "amount <= ?", lambda r: r["amount"] <= bound),
        ):
            self.assert_filter({"amount": f"{prefix}{bound}"}, sql, (bound,), check)
        self.assertEqual(
            self.count(amount=f">={bound}") + self.count(amount=f"<{bound}"), server.SEED_ROWS
        )

    def test_comparison_takes_exactly_one_number(self) -> None:
        # Not `>=100` with the rest ignored, and not a range: not a filter.
        for value in (
            ">=100-500", ">100-500", "<=100,500", "<100-", ">=", ">=1e3", ">=+5",
            ">= 5", ">=1_000", ">=.5", ">=5.", ">=²",
        ):  # fmt: skip
            self.assertEqual(self.count(amount=value), server.SEED_ROWS, value)
        self.assertEqual(self.count(amount=">=100.5"), self.count(amount=">100.4999"))
        # A negative number is one number: every amount is above it.
        self.assertEqual(self.count(amount=">-5"), server.SEED_ROWS)
        self.assertEqual(self.count(amount="<-5"), 0)

    def test_negation_keeps_rows_with_no_value(self) -> None:
        # Every seeded column is NOT NULL, so the condition is run against a
        # table that has a NULL: `NOT (status IN (...))` alone would drop it.
        conn = sqlite3.connect(":memory:")
        conn.execute("CREATE TABLE orders (status TEXT, customer TEXT)")
        conn.executemany(
            "INSERT INTO orders VALUES (?, ?)",
            [("paid", "Ada"), ("shipped", None), (None, "Grace"), (None, None)],
        )

        def matching(key: str, raw: str) -> int:
            condition = server.parse_filter(key, raw)
            self.assertIsNotNone(condition, raw)
            query = f"SELECT COUNT(*) FROM orders WHERE {condition.sql}"
            return conn.execute(query, condition.params).fetchone()[0]

        for key, plain, negated in (
            ("status", "paid", "!paid"),
            ("customer", "ada", "!ada"),
            ("customer", "=Ada", "!=Ada"),
        ):
            self.assertEqual(matching(key, plain) + matching(key, negated), 4, negated)
        self.assertEqual(matching("status", "!paid"), 3)
        self.assertEqual(matching("customer", "!=Ada"), 3)
        conn.close()

    def test_literal_escape(self) -> None:
        # `~` makes the rest literal: no customer contains "!ada" or "=ada".
        self.assertEqual(self.count(customer="~!ada"), 0)
        self.assertEqual(self.count(customer="~=ada"), 0)
        self.assertEqual(self.count(customer="~ada"), self.count(customer="ada"))
        self.assertEqual(self.count(customer="!~ada"), self.count(customer="!ada"))

    def test_operator_the_filter_type_does_not_take_is_inactive(self) -> None:
        for params in (
            {"amount": "!5"}, {"status": "=paid"}, {"status": ">paid"},
            {"customer": ">a"}, {"status": "!"}, {"amount": ">abc"},
        ):  # fmt: skip
            self.assertEqual(self.count(**params), server.SEED_ROWS, params)

    def test_timerange_takes_no_operator(self) -> None:
        start = ms("2026-11-20T00:00:00Z")
        self.assertEqual(self.count(created_at=f">{start}"), server.SEED_ROWS)

    def test_operators_combine_and_page(self) -> None:
        rows = self.walk(size=150, status="!cancelled", amount=">=400")
        expected = self.sql(
            "SELECT COUNT(*) FROM orders WHERE status <> 'cancelled' AND amount >= 400"
        )[0][0]
        self.assertEqual(len(rows), expected)
        self.assertEqual(len({r["id"] for r in rows}), expected)

    def test_facets_honour_operators(self) -> None:
        facets = self.list(status="!paid")["meta"]["facets"]
        self.assertNotIn("paid", [row["value"] for row in facets["status"]["rows"]])


class SortTest(ServerCase):
    def test_default_sort_is_created_at_desc(self) -> None:
        stamps = [r["created_at"] for r in self.list(size=100)["data"]]
        self.assertEqual(stamps, sorted(stamps, reverse=True))

    def test_sort_asc_and_desc(self) -> None:
        for key in ("amount", "quantity", "customer", "created_at", "id"):
            for desc in (False, True):
                values = [r[key] for r in self.list(size=100, sort=f"{key}.{'desc' if desc else 'asc'}")["data"]]
                self.assertEqual(values, sorted(values, reverse=desc), (key, desc))

    def test_unknown_or_unsortable_sort_falls_back(self) -> None:
        default = self.list(size=10)
        for value in ("nope.asc", "product.asc", "amount.sideways", "amount", "amount);--.asc"):
            self.assertEqual(self.list(size=10, sort=value), default, value)


class PaginationTest(ServerCase):
    def assert_complete(self, rows: list[dict[str, Any]], expected: int) -> None:
        ids = [r["id"] for r in rows]
        self.assertEqual(len(ids), len(set(ids)), "duplicates across pages")
        self.assertEqual(len(ids), expected, "gaps across pages")

    def test_keyset_walk_has_no_gaps_or_duplicates(self) -> None:
        for sort in (None, "amount.asc", "quantity.desc", "customer.asc", "created_at.asc"):
            params = {"size": 97} | ({"sort": sort} if sort else {})
            rows = self.walk(**params)
            self.assert_complete(rows, server.SEED_ROWS)
            # Pages concatenate into one globally sorted list.
            single = self.sql(
                "SELECT id FROM orders ORDER BY {0} {1}, id {1}".format(
                    *(sort.split(".") if sort else ("created_at", "desc"))
                )
            )
            self.assertEqual([r["id"] for r in rows], [r[0] for r in single], sort)

    def test_keyset_walk_with_filters(self) -> None:
        params = {"size": 23, "status": "paid,refunded", "amount": "20-900", "sort": "amount.desc"}
        expected = self.list(**params)["meta"]["filterRowCount"]
        self.assert_complete(self.walk(**params), expected)

    def test_last_page_has_null_cursor(self) -> None:
        page = self.list(size=server.MAX_SIZE, customer="Ada Lovelace")
        self.assertLessEqual(len(page["data"]), server.MAX_SIZE)
        if page["meta"]["filterRowCount"] <= server.MAX_SIZE:
            self.assertIsNone(page["nextCursor"])

    def test_bad_cursor_is_400(self) -> None:
        self.assertEqual(self.request("/api/orders", {"cursor": "kgarbage!"})[0], 400)
        cursor = self.list(size=5, sort="amount.asc")["nextCursor"]
        status, _, body = self.request("/api/orders", {"cursor": cursor, "sort": "customer.asc"})
        self.assertEqual(status, 400, body)

    def test_out_of_range_cursor_is_400(self) -> None:
        for cursor in ("9" * 30, str(server.UNIX_MS_MAX + 1), "²"):
            status, _, body = self.request("/api/orders", {"cursor": cursor})
            self.assertEqual(status, 400, (cursor, body))
        # A keyset cursor whose value does not fit SQLite's 64-bit INTEGER.
        huge = server.encode_cursor("amount", False, 2**70, "ord_00001")
        status, _, body = self.request("/api/orders", {"cursor": huge, "sort": "amount.asc"})
        self.assertEqual(status, 400, body)

    def test_zero_padded_timestamp_cursor_is_accepted(self) -> None:
        stamp = 1_900_000_000_000
        expected = self.list(size=5, cursor=stamp, direction="next")
        padded = "0" * 20 + str(stamp)
        self.assertEqual(self.list(size=5, cursor=padded, direction="next"), expected)
        status, _, body = self.request("/api/orders", {"cursor": "0" * 20 + str(server.UNIX_MS_MAX + 1)})
        self.assertEqual(status, 400, body)

    def test_direction_prev_is_refused(self) -> None:
        self.assertEqual(self.request("/api/orders", {"cursor": "1", "direction": "prev"})[0], 400)

    def test_timestamp_cursor_strategy(self) -> None:
        """The DataTableRemote default: cursor=<Date.now()>&direction=next, numeric cursors."""
        cursor: int | None = 1_900_000_000_000
        rows: list[dict[str, Any]] = []
        sizes = []
        while cursor is not None:
            page = self.list(size=50, cursor=cursor, direction="next")
            self.assertTrue(page["nextCursor"] is None or isinstance(page["nextCursor"], int))
            rows += page["data"]
            sizes.append(len(page["data"]))
            if page["nextCursor"] is not None:
                # The cursor is the last row's timestamp, and no row on the page
                # shares it with the next page (strict `<` on the next request).
                self.assertEqual(page["nextCursor"], ms(page["data"][-1]["created_at"]))
            cursor = page["nextCursor"]
        self.assert_complete(rows, server.SEED_ROWS)
        stamps = [ms(r["created_at"]) for r in rows]
        self.assertEqual(stamps, sorted(stamps, reverse=True))
        self.assertTrue(all(s <= 50 for s in sizes[:-1]))

    def test_timestamp_cursor_keeps_tied_group_whole(self) -> None:
        tied = self.sql(
            "SELECT created_at, COUNT(*) FROM orders GROUP BY created_at HAVING COUNT(*) > 1 LIMIT 1"
        )
        self.assertTrue(tied, "seed should contain tied timestamps")
        stamp, count = tied[0]
        page = self.list(size=1, cursor=stamp + 1, direction="next")
        self.assertEqual(len(page["data"]), count)
        self.assertEqual({ms(r["created_at"]) for r in page["data"]}, {stamp})


class UnexpectedErrorTest(ServerCase):
    def test_unexpected_exception_is_a_500_json_body(self) -> None:
        store = self.srv.store
        original = store.list

        def boom(query: dict[str, str]) -> dict[str, Any]:
            raise RuntimeError("secret internals")

        store.list = boom  # type: ignore[method-assign]
        try:
            status, headers, body = self.request("/api/orders")
        finally:
            store.list = original  # type: ignore[method-assign]
        self.assertEqual(status, 500)
        self.assertEqual(body, {"error": "internal server error"})
        self.assertEqual(headers["Content-Type"], "application/json")
        # The connection survives and the next request is served.
        self.assertEqual(self.request("/api/orders", {"size": 1})[0], 200)


class FacetTest(ServerCase):
    def test_facets_match_direct_sql(self) -> None:
        params = {"status": "paid,shipped,delivered", "express": "false", "amount": "100-800"}
        facets = self.list(size=1, **params)["meta"]["facets"]
        self.assertEqual(set(facets), {"status", "quantity", "express", "amount"})

        where3 = "status IN ('paid','shipped','delivered') AND express = 0 AND amount BETWEEN 100 AND 800"
        where2 = "status IN ('paid','shipped','delivered') AND express = 0"

        for key in ("status", "quantity", "express"):
            expected = {
                (bool(v) if key == "express" else v): n
                for v, n in self.sql(f"SELECT {key}, COUNT(*) FROM orders WHERE {where3} GROUP BY {key}")
            }
            got = {r["value"]: r["total"] for r in facets[key]["rows"]}
            self.assertEqual(got, expected, key)
            self.assertEqual(facets[key]["total"], sum(expected.values()))

        # Slider bounds come from every filter except the sliders themselves.
        low, high, count = self.sql(f"SELECT MIN(amount), MAX(amount), COUNT(*) FROM orders WHERE {where2}")[0]
        self.assertEqual(facets["amount"], {"rows": [], "total": count, "min": low, "max": high})

    def test_facet_value_types(self) -> None:
        facets = self.list(size=1)["meta"]["facets"]
        self.assertTrue(all(isinstance(r["value"], bool) for r in facets["express"]["rows"]))
        self.assertTrue(all(isinstance(r["value"], int) for r in facets["quantity"]["rows"]))
        self.assertEqual(sum(r["total"] for r in facets["status"]["rows"]), server.SEED_ROWS)


class AuthTest(ServerCase):
    api_key = "test-key-123"

    def test_missing_or_wrong_token_is_401(self) -> None:
        for headers in ({}, {"Authorization": "Bearer nope"}, {"Authorization": "Basic dGVzdC1rZXktMTIz"}):
            for path in ("/api/orders", "/api/orders/schema"):
                status, response_headers, body = self.request(path, {"size": 1}, headers)
                self.assertEqual(status, 401, (path, headers))
                self.assertTrue(response_headers["WWW-Authenticate"].startswith("Bearer"))
                self.assertEqual(response_headers["Access-Control-Allow-Origin"], "*")
                self.assertIn("error", body)

    def test_valid_token_and_manifest_declares_bearer(self) -> None:
        auth = {"Authorization": f"Bearer {self.api_key}"}
        status, _, manifest = self.request("/api/orders/schema", headers=auth)
        self.assertEqual(status, 200)
        self.assertEqual(manifest["auth"], {"type": "bearer"})
        status, _, page = self.request("/api/orders", {"size": 2}, auth)
        self.assertEqual(status, 200)
        self.assertEqual(len(page["data"]), 2)

    def test_preflight_needs_no_token(self) -> None:
        self.assertEqual(self.request("/api/orders", method="OPTIONS")[0], 204)


class CliTest(unittest.TestCase):
    def test_flags(self) -> None:
        proc = subprocess.Popen(
            [sys.executable, os.path.join(os.path.dirname(__file__), "server.py"), "--port", "0", "--api-key", "k"],
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True,
        )
        try:
            line = proc.stdout.readline().strip()
            self.assertRegex(line, r"^listening on http://127\.0\.0\.1:\d+/api/orders/schema$")
            url = line.removeprefix("listening on ")
            with self.assertRaises(HTTPError) as caught:
                urlopen(url)
            self.assertEqual(caught.exception.code, 401)
            with urlopen(Request(url, headers={"Authorization": "Bearer k"})) as res:
                self.assertEqual(json.load(res)["auth"], {"type": "bearer"})
        finally:
            proc.terminate()
            proc.wait(5)
            proc.stdout.close()


if __name__ == "__main__":
    unittest.main()
