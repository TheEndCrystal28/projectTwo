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

            rec = {
                "id":"test-record", "ts":1, "kind":"score", "dim":"personal",
                "delta":1.3, "reason":"decimal test", "sid":"S01", "gid":"G1",
                "roundId":"R1", "batch":"b", "operator":"test"
            }
            server.insert_record(con, rec)
            row = con.execute("SELECT delta_tenths FROM records WHERE id='test-record'").fetchone()
            assert row[0] == 13
            assert server.row_record(con.execute("SELECT * FROM records WHERE id='test-record'").fetchone())["delta"] == 1.3
            con.close()
        finally:
            server.DB_PATH = old
    print("server tests: OK")

if __name__ == "__main__":
    main()
