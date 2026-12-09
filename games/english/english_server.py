#!/usr/bin/env python3
"""Server-authoritative storage and API for English Training Camp."""
import datetime
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent
SEED_FILE = Path(os.environ.get(
    "ENGLISH_GAME_SEED",
    str(ROOT / "英语训练营备份_2026-12-09 (1).json")
))
DB_FILE = Path(os.environ.get(
    "ENGLISH_GAME_DB",
    "/var/lib/english-game/english_game.db"
))
HOST = os.environ.get("ENGLISH_GAME_HOST", "127.0.0.1")
PORT = int(os.environ.get("ENGLISH_GAME_PORT", "8001"))
MAX_BODY = 12 * 1024 * 1024
SESSION_SECONDS = 12 * 60 * 60
SESSIONS = {}
LOGIN_ATTEMPTS = {}


def connect():
    DB_FILE.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_FILE), timeout=20)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout = 20000")
    return conn


def password_digest(salt, password):
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), 120000).hex()


def clean_game_state(data):
    if not isinstance(data, dict):
        raise ValueError("game state must be an object")
    if not isinstance(data.get("students"), list):
        raise ValueError("students must be a list")
    if len(data["students"]) > 500:
        raise ValueError("too many students")
    data = dict(data)
    settings = data.get("settings")
    if isinstance(settings, dict):
        settings = dict(settings)
        settings.pop("teacherPass", None)
        data["settings"] = settings
    return data


def initialise():
    with connect() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS game_state (
                id INTEGER PRIMARY KEY CHECK (id=1),
                payload TEXT NOT NULL,
                revision INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
        """)
        conn.execute("""
            CREATE TABLE IF NOT EXISTS server_secrets (
                name TEXT PRIMARY KEY,
                value TEXT NOT NULL
            )
        """)
        row = conn.execute(
            "SELECT payload FROM game_state WHERE id=1"
        ).fetchone()
        if row is None:
            seed = None
            if SEED_FILE.is_file():
                with SEED_FILE.open("r", encoding="utf-8") as handle:
                    seed = json.load(handle)
            if not isinstance(seed, dict) or not isinstance(seed.get("students"), list):
                raise RuntimeError("Seed backup missing or invalid: %s" % SEED_FILE)
            seed = clean_game_state(seed)

            # Migrate the previous score-sync database when it exists. Its
            # points and roster are newer than the checked-in JSON backup.
            old_tables = set(row[0] for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall())
            if "students" in old_tables:
                old_students = conn.execute(
                    "SELECT id, name, points, active FROM students"
                ).fetchall()
                if old_students:
                    old_by_id = dict((str(row["id"]), row) for row in old_students)
                    kept = []
                    for student in seed.get("students", []):
                        sid = str(student.get("id", ""))
                        row = old_by_id.get(sid)
                        if row is None or not row["active"]:
                            continue
                        student["name"] = row["name"]
                        student["points"] = max(int(student.get("points", 0)), int(row["points"]))
                        kept.append(student)
                    seed["students"] = kept

                    # Preserve students added after the JSON backup was made.
                    known = set(s.get("id") for s in seed["students"])
                    for row in old_students:
                        sid = str(row["id"])
                        if row["active"] and sid not in known:
                            seed["students"].append({
                                "id": sid, "name": row["name"], "points": int(row["points"]),
                                "avatar": {"char": "m1", "pet": "penguin", "bg": "sky",
                                           "accs": {"head": None, "face": None, "neck": None},
                                           "weapon": None, "png": "主角-拳",
                                           "pngWeapon": None, "pngSkill": None},
                                "owned": ["pet_penguin", "png_主角-拳", "png_欧阳雪"],
                                "equipped": {"pet": "pet_penguin"},
                                "petFeed": {"lv": 0, "progress": 0}, "petEvo": False,
                                "stats": {"rounds": 0, "correct": 0, "total": 0,
                                          "perfect": {"w": 0, "r": 0, "g": 0},
                                          "streak": 0, "lastPlay": "", "roundLog": [],
                                          "firstAcc": {}, "recentAcc": []},
                                "daily": {"date": "", "earned": 0, "lost": 0,
                                          "pkUsed": 0, "targets": {}},
                                "weak": {}, "repeats": [], "mistakes": [], "badges": [],
                                "pointLog": [], "pkWins": 0, "pkLosses": 0, "pkStreak": 0,
                                "weekly": {"wk": "", "prog": {}, "claimed": {}},
                                "wAffixes": {}, "arena": {}, "champSince": 0, "gender": "男"
                            })

                if "score_events" in old_tables:
                    event_rows = conn.execute(
                        "SELECT event_id, student_id, delta, reason, created_at "
                        "FROM score_events ORDER BY created_at DESC"
                    ).fetchall()
                    student_map = dict((str(s.get("id")), s) for s in seed["students"])
                    for event in event_rows:
                        student = student_map.get(str(event["student_id"]))
                        if student is None:
                            continue
                        logs = student.setdefault("pointLog", [])
                        duplicate = any(
                            int(log.get("t", 0)) == int(event["created_at"]) and
                            int(log.get("d", 0)) == int(event["delta"]) and
                            str(log.get("r", "")) == str(event["reason"])
                            for log in logs
                        )
                        if not duplicate:
                            logs.insert(0, {
                                "t": int(event["created_at"]),
                                "d": int(event["delta"]),
                                "r": str(event["reason"]),
                                "_syncId": "server-event:" + str(event["event_id"])
                            })
                        del logs[60:]

            conn.execute(
                "INSERT INTO game_state (id, payload, revision, updated_at) VALUES (1, ?, 1, ?)",
                (json.dumps(seed, ensure_ascii=False, separators=(",", ":")), int(time.time()))
            )
        salt_row = conn.execute(
            "SELECT value FROM server_secrets WHERE name='teacher_salt'"
        ).fetchone()
        if salt_row is None:
            salt = secrets.token_hex(16)
            digest = password_digest(salt, os.environ.get("ENGLISH_GAME_TEACHER_PASSWORD", "1234"))
            conn.execute(
                "INSERT INTO server_secrets (name, value) VALUES ('teacher_salt', ?)",
                (salt,)
            )
            conn.execute(
                "INSERT INTO server_secrets (name, value) VALUES ('teacher_password_hash', ?)",
                (digest,)
            )


def read_state():
    with connect() as conn:
        row = conn.execute(
            "SELECT payload, revision, updated_at FROM game_state WHERE id=1"
        ).fetchone()
    return json.loads(row["payload"]), int(row["revision"]), int(row["updated_at"])


def teacher_token(handler):
    header = handler.headers.get("Authorization", "")
    if not header.startswith("Bearer "):
        return False
    token = header[7:].strip()
    expiry = SESSIONS.get(token)
    if not expiry or expiry < time.time():
        SESSIONS.pop(token, None)
        return False
    return True


def teacher_password_matches(password):
    with connect() as conn:
        rows = conn.execute(
            "SELECT name, value FROM server_secrets WHERE name IN ('teacher_salt','teacher_password_hash')"
        ).fetchall()
    values = dict((row["name"], row["value"]) for row in rows)
    if "teacher_salt" not in values or "teacher_password_hash" not in values:
        return False
    candidate = password_digest(values["teacher_salt"], password)
    return hmac.compare_digest(candidate, values["teacher_password_hash"])


def teacher_protected_change(old, new):
    old_settings = dict(old.get("settings", {}))
    new_settings = dict(new.get("settings", {}))
    old_settings.pop("lastSeenSeason", None)
    new_settings.pop("lastSeenSeason", None)
    if old_settings != new_settings:
        return True
    for key in ("bank", "shop", "priceOverride"):
        if old.get(key) != new.get(key):
            return True
    old_students = [(str(s.get("id", "")), str(s.get("name", ""))) for s in old.get("students", [])]
    new_students = [(str(s.get("id", "")), str(s.get("name", ""))) for s in new.get("students", [])]
    return old_students != new_students


def new_pk_log_entries(old, new):
    old_ids = set()
    for item in old.get("pkLog", []):
        if isinstance(item, dict):
            old_ids.add(str(item.get("id", "")))
    result = []
    for item in new.get("pkLog", []):
        if isinstance(item, dict) and str(item.get("id", "")) not in old_ids:
            result.append(item)
    return result


def pk_is_open():
    # Singapore has no daylight-saving time; fixed UTC+8 is intentional.
    now = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8)))
    minute = now.hour * 60 + now.minute
    return 8 * 60 <= minute <= 17 * 60 + 35


class Handler(BaseHTTPRequestHandler):
    server_version = "EnglishGame/2.0"

    def log_message(self, fmt, *args):
        print("%s - %s" % (self.log_date_time_string(), fmt % args))

    def send_json(self, status, payload, extra_headers=None):
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if extra_headers:
            for key, value in extra_headers:
                self.send_header(key, value)
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 1 or length > MAX_BODY:
                raise ValueError("invalid request size")
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            raise ValueError("invalid JSON request")

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/state":
            state, revision, updated_at = read_state()
            self.send_json(200, {
                "db": state,
                "revision": revision,
                "updated_at": updated_at,
                "server_time": int(time.time() * 1000),
                "pk_open": pk_is_open()
            })
            return
        if path == "/health":
            self.send_json(200, {"ok": True, "pk_open": pk_is_open()})
            return
        self.send_json(404, {"error": "not_found"})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            data = self.read_json()
        except ValueError as exc:
            self.send_json(400, {"error": str(exc)})
            return

        if path == "/teacher-login":
            password = str(data.get("password", ""))
            client_ip = self.client_address[0]
            now = time.time()
            recent = [stamp for stamp in LOGIN_ATTEMPTS.get(client_ip, [])
                      if now - stamp < 300]
            if len(recent) >= 8:
                LOGIN_ATTEMPTS[client_ip] = recent
                self.send_json(429, {"error": "too_many_attempts"})
                return
            if not teacher_password_matches(password):
                recent.append(now)
                LOGIN_ATTEMPTS[client_ip] = recent
                self.send_json(401, {"error": "invalid_password"})
                return
            LOGIN_ATTEMPTS.pop(client_ip, None)
            token = secrets.token_hex(32)
            SESSIONS[token] = time.time() + SESSION_SECONDS
            self.send_json(200, {"ok": True, "token": token, "expires_in": SESSION_SECONDS})
            return

        if path == "/teacher-password":
            if not teacher_token(self):
                self.send_json(401, {"error": "teacher_auth_required"})
                return
            new_password = str(data.get("new_password", ""))
            if len(new_password) != 4 or not new_password.isdigit():
                self.send_json(400, {"error": "password_must_be_four_digits"})
                return
            salt = secrets.token_hex(16)
            digest = password_digest(salt, new_password)
            with connect() as conn:
                conn.execute("UPDATE server_secrets SET value=? WHERE name='teacher_salt'", (salt,))
                conn.execute("UPDATE server_secrets SET value=? WHERE name='teacher_password_hash'", (digest,))
            SESSIONS.clear()
            self.send_json(200, {"ok": True})
            return

        self.send_json(404, {"error": "not_found"})

    def do_PUT(self):
        if urlparse(self.path).path != "/state":
            self.send_json(404, {"error": "not_found"})
            return
        try:
            request = self.read_json()
            incoming = clean_game_state(request.get("db"))
            expected_revision = int(request.get("revision"))
        except (ValueError, TypeError) as exc:
            self.send_json(400, {"error": str(exc)})
            return

        with connect() as conn:
            conn.execute("BEGIN IMMEDIATE")
            row = conn.execute(
                "SELECT payload, revision FROM game_state WHERE id=1"
            ).fetchone()
            current = json.loads(row["payload"])
            revision = int(row["revision"])
            if expected_revision != revision:
                conn.rollback()
                self.send_json(409, {
                    "error": "revision_conflict",
                    "revision": revision,
                    "message": "The game was updated on another device. Reload before continuing."
                })
                return

            if (request.get("teacher_mode") or teacher_protected_change(current, incoming)) and not teacher_token(self):
                conn.rollback()
                self.send_json(401, {"error": "teacher_auth_required"})
                return

            if new_pk_log_entries(current, incoming):
                if not current.get("settings", {}).get("pkEnabled", True):
                    conn.rollback()
                    self.send_json(403, {"error": "pk_disabled"})
                    return
                if not pk_is_open():
                    conn.rollback()
                    self.send_json(403, {
                        "error": "pk_closed",
                        "message": "PK is available only from 8:00 AM to 5:35 PM Singapore time."
                    })
                    return

            next_revision = revision + 1
            conn.execute(
                "UPDATE game_state SET payload=?, revision=?, updated_at=? WHERE id=1",
                (
                    json.dumps(incoming, ensure_ascii=False, separators=(",", ":")),
                    next_revision,
                    int(time.time())
                )
            )
            conn.commit()

        self.send_json(200, {
            "ok": True,
            "revision": next_revision,
            "updated_at": int(time.time())
        })

    def do_OPTIONS(self):
        self.send_json(204, {})


if __name__ == "__main__":
    initialise()
    print("English Game API listening on %s:%s" % (HOST, PORT), flush=True)
    HTTPServer((HOST, PORT), Handler).serve_forever()
