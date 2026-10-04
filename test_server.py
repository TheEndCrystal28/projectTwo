#!/usr/bin/env python3
"""Small SQLite/API regression test for the migration layer."""
import json
import tempfile
from pathlib import Path

import server

def main():
    with tempfile.TemporaryDirectory() as td:
        old = server.DB_PATH
        server.DB_PATH = Path(td) / "test.db"
        try:
            con = server.connect()
            server.seed_defaults(con)
            state = server.read_state(con)
            assert len(state["students"]) == 34
            assert len(state["groups"]) == 10
            assert len(state["rounds"]) == 1
            assert "pin" not in state["meta"][0]

            encoded = server.hash_password("test-password-123")
            assert encoded != "test-password-123"
            assert server.verify_password("test-password-123", encoded)
            assert not server.verify_password("wrong-password", encoded)

            rec = {
                "id":"test-record", "ts":1, "kind":"score", "dim":"personal",
                "delta":1.3, "reason":"decimal test", "sid":"S01", "gid":"G1",
                "roundId":"R1", "batch":"b", "operator":"test"
            }
            server.insert_record(con, rec)
            row = con.execute("SELECT delta_tenths FROM records WHERE id='test-record'").fetchone()
            assert row[0] == 13
            assert server.row_record(con.execute("SELECT * FROM records WHERE id='test-record'").fetchone())["delta"] == 1.3

            server.insert_shop(con, {"id":"test-shop","name":"Decimal shop","cost":2.7,"stock":3,"desc":"x","enabled":True})
            server.insert_redeem(con, {"id":"test-redeem","ts":2,"sid":"S01","itemId":"test-shop","name":"Decimal shop","cost":2.7,"status":"pending","roundId":"R1"})
            server.insert_prize(con, {"id":"test-prize","name":"Decimal prize","cost":4.1,"honor":1.6,"scope":"one","enabled":True})
            server.insert_draw(con, {"id":"test-draw","ts":3,"gid":"G1","groupName":"第1组","prizeName":"Decimal prize","cost":4.1,"honor":1.6,"roundId":"R1","memberNames":["钟佳雯"]})
            state = server.read_state(con)
            assert next(x for x in state["records"] if x["id"] == "test-record")["delta"] == 1.3
            assert next(x for x in state["shop"] if x["id"] == "test-shop")["cost"] == 2.7
            assert next(x for x in state["redeems"] if x["id"] == "test-redeem")["cost"] == 2.7
            prize = next(x for x in state["prizes"] if x["id"] == "test-prize")
            assert prize["cost"] == 4.1 and prize["honor"] == 1.6
            draw = next(x for x in state["draws"] if x["id"] == "test-draw")
            assert draw["cost"] == 4.1 and draw["honor"] == 1.6
            con.close()
        finally:
            server.DB_PATH = old
    print("server tests: OK")

if __name__ == "__main__":
    main()
