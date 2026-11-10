#!/usr/bin/env python3
"""Standalone English Training Camp score-sync API.

This service intentionally has its own SQLite database and does not import
or connect to Magic Rewards' server or database.
"""
import json
import os
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
SEED_FILE = Path(os.environ.get(
    "ENGLISH_GAME_SEED",
    str(ROOT / "英语训练营备份_2026-11-10.json")
))
DB_FILE = Path(os.environ.get(
    "ENGLISH_GAME_DB",
    "/var/lib/english-game/english_game.db"
))
HOST = os.environ.get("ENGLISH_GAME_HOST", "127.0.0.1")
PORT = int(os.environ.get("ENGLISH_GAME_PORT", "8001"))


def connect():
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_FILE), timeout=15)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    return conn


def initialise():
    with connect() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS students (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                points INTEGER NOT NULL DEFAULT 0,
                active INTEGER NOT NULL DEFAULT 1,
                updated_at INTEGER NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS score_events (
                event_id TEXT PRIMARY KEY,
                student_id TEXT NOT NULL,
                delta INTEGER NOT NULL,
                reason TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            )
        """)
        count = conn.execute(
            "SELECT COUNT(*) FROM students WHERE active=1"
        ).fetchone()[0]
        if count == 0 and SEED_FILE.is_file():
            with SEED_FILE.open("r", encoding="utf-8") as handle:
                seed = json.load(handle)
            for student in seed.get("students", []):
                sid = str(student.get("id", "")).strip()
                name = str(student.get("name", "")).strip()
                if sid and name:
                    conn.execute(
                        """INSERT OR IGNORE INTO students
                           (id, name, points, active, updated_at)
                           VALUES (?, ?, ?, 1, ?)""",
                        (sid, name, int(student.get("points", 0)), int(time.time()))
                    )


class Handler(BaseHTTPRequestHandler):
    server_version = "EnglishGameSync/1.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.log_date_time_string(), fmt % args))

    def send_json(self, status, payload):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > 1024 * 1024:
                raise ValueError("invalid request size")
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            raise ValueError("invalid JSON request")

    def do_GET(self):
        if urlparse(self.path).path != "/state":
            self.send_json(404, {"error": "not_found"})
            return
        with connect() as conn:
            rows = conn.execute(
                """SELECT id, name, points FROM students
                   WHERE active=1 ORDER BY rowid"""
            ).fetchall()
        self.send_json(200, {
            "students": [
                {"id": row["id"], "name": row["name"], "points": row["points"]}
                for row in rows
            ]
        })

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return

        if path == "/roster":
            students = data.get("students")
            if not isinstance(students, list) or len(students) > 500:
                self.send_json(400, {"error": "invalid_roster"})
                return
            now = int(time.time())
            with connect() as conn:
                for student in students:
                    if not isinstance(student, dict):
                        continue
                    sid = str(student.get("id", "")).strip()
                    name = str(student.get("name", "")).strip()
                    if not sid or not name or len(sid) > 128 or len(name) > 100:
                        continue
                    conn.execute(
                        """INSERT INTO students (id, name, points, active, updated_at)
                           VALUES (?, ?, 0, 1, ?)
                           ON CONFLICT(id) DO UPDATE SET
                             name=excluded.name, active=1, updated_at=excluded.updated_at""",
                        (sid, name, now)
                    )
            self.send_json(200, {"ok": True, "count": len(students)})
            return

        if path == "/score-event":
            event_id = str(data.get("event_id", "")).strip()
            sid = str(data.get("student_id", "")).strip()
            name = str(data.get("student_name", "")).strip() or sid
            reason = str(data.get("reason", ""))[:300]
            try:
                delta = int(data.get("delta"))
                created_at = int(data.get("timestamp", now_ms()))
            except (TypeError, ValueError):
                self.send_json(400, {"error": "invalid_score_event"})
                return
            if not event_id or not sid or len(event_id) > 200 or len(sid) > 128:
                self.send_json(400, {"error": "missing_event_or_student_id"})
                return
            if abs(delta) > 100000:
                self.send_json(400, {"error": "delta_out_of_range"})
                return
            with connect() as conn:
                conn.execute("BEGIN IMMEDIATE")
                existing = conn.execute(
                    "SELECT 1 FROM score_events WHERE event_id=?", (event_id,)
                ).fetchone()
                if not existing:
                    conn.execute(
                        """INSERT INTO students (id, name, points, active, updated_at)
                           VALUES (?, ?, 0, 1, ?)
                           ON CONFLICT(id) DO UPDATE SET
                             name=excluded.name, active=1, updated_at=excluded.updated_at""",
                        (sid, name, int(time.time()))
                    )
                    conn.execute(
                        """UPDATE students SET points=MAX(0, points + ?), updated_at=?
                           WHERE id=?""",
                        (delta, int(time.time()), sid)
                    )
                    conn.execute(
                        """INSERT INTO score_events
                           (event_id, student_id, delta, reason, created_at)
                           VALUES (?, ?, ?, ?, ?)""",
                        (event_id, sid, delta, reason, created_at)
                    )
                row = conn.execute(
                    "SELECT points FROM students WHERE id=?", (sid,)
                ).fetchone()
                conn.commit()
            self.send_json(200, {
                "ok": True,
                "duplicate": bool(existing),
                "student_id": sid,
                "points": row["points"]
            })
            return

        self.send_json(404, {"error": "not_found"})

    def do_DELETE(self):
        parsed = urlparse(self.path)
        if parsed.path != "/student":
            self.send_json(404, {"error": "not_found"})
            return
        from urllib.parse import parse_qs
        sid = parse_qs(parsed.query).get("id", [""])[0].strip()
        if not sid:
            self.send_json(400, {"error": "missing_student_id"})
            return
        with connect() as conn:
            conn.execute(
                "UPDATE students SET active=0, updated_at=? WHERE id=?",
                (int(time.time()), sid)
            )
        self.send_json(200, {"ok": True})


def now_ms():
    return int(time.time() * 1000)


if __name__ == "__main__":
    initialise()
    print("English Game score API listening on %s:%s" % (HOST, PORT), flush=True)
    HTTPServer((HOST, PORT), Handler).serve_forever()
