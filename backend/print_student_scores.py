#!/usr/bin/env python3
"""Read-only diagnostic: print all point balances for every student."""
import os
from pathlib import Path

# The backend service may set MAGIC_REWARDS_DB in its systemd environment.
# A manually launched script does not inherit that environment, so use the
# known production database when it exists and no override was supplied.
DEPLOYED_DB = Path("/var/lib/magic-rewards/magic_rewards.db")
if not os.environ.get("MAGIC_REWARDS_DB") and DEPLOYED_DB.is_file():
    os.environ["MAGIC_REWARDS_DB"] = str(DEPLOYED_DB)

from server import DB_PATH, connect, read_state, is_initialized


def main():
    con = connect()
    try:
        initialized = is_initialized(con)
        state = read_state(con)
    finally:
        con.close()

    students = state["students"]
    print("Database: %s" % DB_PATH)
    print("Initialized: %s" % ("yes" if initialized else "no"))
    print("Students found: %d" % len(students))

    if not initialized or not students:
        print("ERROR: This database has no initialized student roster.")
        print("Check MAGIC_REWARDS_DB or run this script on the backend host.")
        return 1

    rounds = state["rounds"]
    active = next((r for r in rounds if r["status"] == "active"), None)
    if active is None and rounds:
        active = rounds[0]
    round_id = active["id"] if active else None

    print("")
    print("Student | Current personal points | All-time personal points | Honor points")
    for student in students:
        personal = 0
        personal_all = 0
        honor = 0
        for record in state["records"]:
            if record["kind"] != "score" or record["sid"] != student["sid"]:
                continue
            delta = record["delta"]
            if record["dim"] == "personal":
                personal_all += delta
                if round_id is not None and record["roundId"] == round_id:
                    personal += delta
            elif record["dim"] == "honor":
                honor += delta
        print("%s | %s | %s | %s" %
              (student["name"], personal, personal_all, honor))

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
