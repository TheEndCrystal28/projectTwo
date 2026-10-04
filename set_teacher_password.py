#!/usr/bin/env python3
"""Set/reset the teacher password for 班级魔法奖励学院.

Run on the server as root:
    python3 set_teacher_password.py

The password is stored as a salted PBKDF2-SHA256 hash outside SQLite.
"""
from __future__ import annotations

import base64
import getpass
import hashlib
import json
import os
import pwd
import secrets
from pathlib import Path

DB_PATH = Path(os.environ.get("MAGIC_REWARDS_DB", Path(__file__).with_name("magic_rewards.db")))
AUTH_PATH = Path(os.environ.get("MAGIC_REWARDS_AUTH", str(DB_PATH.with_name("teacher-auth.json"))))
PBKDF2_ROUNDS = 600_000


def b64(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def hash_password(password):
    if len(password) < 8:
        raise ValueError("Password must be at least 8 characters long.")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return "pbkdf2-sha256$%d$%s$%s" % (PBKDF2_ROUNDS, b64(salt), b64(digest))


def main():
    print("Magic Rewards Academy — teacher password setup")
    print("Password must be at least 8 characters.")
    while True:
        first = getpass.getpass("New teacher password: ")
        second = getpass.getpass("Confirm password: ")
        if first != second:
            print("Passwords do not match. Try again.\n")
            continue
        if len(first) < 8:
            print("Password is too short. Try again.\n")
            continue
        break

    AUTH_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = AUTH_PATH.with_suffix(AUTH_PATH.suffix + ".tmp")
    tmp.write_text(
        json.dumps({"version": 1, "passwordHash": hash_password(first)}) + "\n",
        encoding="utf-8",
    )
    os.replace(tmp, AUTH_PATH)
    try:
        os.chmod(AUTH_PATH, 0o640)
        user = pwd.getpwnam("www-data")
        os.chown(AUTH_PATH, user.pw_uid, user.pw_gid)
    except (OSError, KeyError):
        pass

    print("Password updated successfully.")
    print("Auth file:", AUTH_PATH)


if __name__ == "__main__":
    main()
