#!/usr/bin/env python3
"""Local/API server for 班级魔法奖励学院.

Run locally:
    python3 server.py

The server serves the static app and exposes /api/* backed by SQLite.
No third-party packages are required.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import sys
import time
import uuid
from decimal import Decimal, ROUND_HALF_UP
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

HOST = os.environ.get("MAGIC_REWARDS_HOST", "127.0.0.1")
PORT = int(os.environ.get("MAGIC_REWARDS_PORT", "8000"))
DB_PATH = Path(os.environ.get("MAGIC_REWARDS_DB", Path(__file__).with_name("magic_rewards.db")))
ROOT = Path(__file__).resolve().parent
AUTH_PATH = Path(os.environ.get("MAGIC_REWARDS_AUTH", str(DB_PATH.with_name("teacher-auth.json"))))
SESSION_COOKIE = "__Host-MagicRewardsSession"
HTTP_SESSION_COOKIE = "MagicRewardsSession"
SESSION_TTL = 8 * 60 * 60
SESSIONS = {}
LOGIN_FAILS = {}
PBKDF2_ROUNDS = 600_000

STORES = [
    "students", "groups", "records", "shop", "redeems",
    "prizes", "draws", "wishes", "rounds", "meta",
]

ROSTER = [
    ("第1组", ["钟佳雯","杨凯迪","肖景元","王晓彬","邓天佑"]),
    ("第2组", ["朱晟睿","孙晟睿","李书瑶","胡腾","黄楚仪"]),
    ("第3组", ["薛媛","杨志森","夏庭懿","耿雨晨","王梓铭"]),
    ("第4组", ["徐梓恒","彭诗涵","刘馨雅","万恩铭","谢晨晖"]),
    ("第5组", ["柳丁懿","蔡云钰","陈可心","黄洛曦","李睿麒"]),
    ("第6组", ["杨圳轩","朱子淇","乔子宸","王紫涵","徐子依"]),
]
SOLO_NAMES = ["邵恩泽","邓恺","何家霖","樊君宇"]
BADGES = ["star","moon","book","feather","key","flask","owl","crown"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
    sid TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    group_id TEXT,
    created_at INTEGER NOT NULL,
    avatar TEXT
);

CREATE TABLE IF NOT EXISTS groups_ (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    badge TEXT,
    created_at INTEGER NOT NULL,
    archived INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    kind TEXT NOT NULL,
    dim TEXT NOT NULL,
    delta_tenths INTEGER NOT NULL,
    reason TEXT NOT NULL,
    sid TEXT,
    gid TEXT,
    round_id TEXT,
    batch TEXT,
    operator TEXT,
    src TEXT,
    reversed INTEGER NOT NULL DEFAULT 0,
    manual_set INTEGER NOT NULL DEFAULT 0,
    zero_mark INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_records_sid ON records(sid);
CREATE INDEX IF NOT EXISTS idx_records_round ON records(round_id);
CREATE INDEX IF NOT EXISTS idx_records_batch ON records(batch);

CREATE TABLE IF NOT EXISTS shop (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cost_tenths INTEGER NOT NULL,
    stock INTEGER,
    img TEXT,
    description TEXT,
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS redeems (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    sid TEXT,
    item_id TEXT,
    name TEXT NOT NULL,
    cost_tenths INTEGER NOT NULL,
    status TEXT NOT NULL,
    round_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_redeems_sid ON redeems(sid);

CREATE TABLE IF NOT EXISTS prizes (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    cost_tenths INTEGER NOT NULL,
    honor_tenths INTEGER NOT NULL,
    scope TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS draws (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    gid TEXT,
    group_name TEXT NOT NULL,
    prize_name TEXT NOT NULL,
    cost_tenths INTEGER NOT NULL,
    honor_tenths INTEGER NOT NULL,
    round_id TEXT,
    member_names_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_draws_gid ON draws(gid);

CREATE TABLE IF NOT EXISTS wishes (
    id TEXT PRIMARY KEY,
    ts INTEGER NOT NULL,
    sid TEXT,
    text TEXT NOT NULL,
    status TEXT NOT NULL,
    reply TEXT,
    done_at INTEGER,
    source TEXT,
    drawn INTEGER NOT NULL DEFAULT 0,
    drawn_at INTEGER,
    drawn_round_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_wishes_sid ON wishes(sid);

CREATE TABLE IF NOT EXISTS rounds (
    id TEXT PRIMARY KEY,
    seq INTEGER NOT NULL,
    name TEXT NOT NULL,
    start_at INTEGER NOT NULL,
    status TEXT NOT NULL,
    closed_at INTEGER
);

CREATE TABLE IF NOT EXISTS round_snapshots (
    round_id TEXT NOT NULL,
    gid TEXT NOT NULL,
    name TEXT NOT NULL,
    pts_tenths INTEGER NOT NULL,
    type TEXT NOT NULL,
    PRIMARY KEY(round_id, gid)
);

CREATE TABLE IF NOT EXISTS settings (
    id TEXT PRIMARY KEY,
    class_name TEXT NOT NULL,
    term_name TEXT NOT NULL,
    pin TEXT NOT NULL,
    cycle_weeks INTEGER NOT NULL,
    data_state TEXT NOT NULL,
    plus_reasons_json TEXT NOT NULL,
    minus_reasons_json TEXT NOT NULL
);
"""

def _b64(data):
    return base64.urlsafe_b64encode(data).decode("ascii").rstrip("=")


def _unb64(text):
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def hash_password(password):
    if not isinstance(password, str) or len(password) < 8:
        raise ValueError("teacher password must be at least 8 characters")
    salt = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, PBKDF2_ROUNDS)
    return "pbkdf2-sha256$%d$%s$%s" % (PBKDF2_ROUNDS, _b64(salt), _b64(digest))


def verify_password(password, encoded):
    try:
        algo, rounds, salt, digest = encoded.split("$", 3)
        if algo != "pbkdf2-sha256":
            return False
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), _unb64(salt), int(rounds))
        return hmac.compare_digest(actual, _unb64(digest))
    except (ValueError, TypeError):
        return False


def load_password_hash():
    try:
        payload = json.loads(AUTH_PATH.read_text(encoding="utf-8"))
        return payload.get("passwordHash")
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return None


def save_password_hash(encoded):
    AUTH_PATH.parent.mkdir(parents=True, exist_ok=True)
    tmp = AUTH_PATH.with_suffix(AUTH_PATH.suffix + ".tmp")
    tmp.write_text(json.dumps({"version": 1, "passwordHash": encoded}, ensure_ascii=False) + "\\n", encoding="utf-8")
    os.replace(tmp, AUTH_PATH)
    try:
        os.chmod(AUTH_PATH, 0o640)
    except OSError:
        pass


def request_scheme(handler):
    # Nginx terminates TLS and forwards the original scheme in this header.
    proto = handler.headers.get("X-Forwarded-Proto", "http").split(",", 1)[0].strip().lower()
    return "https" if proto == "https" else "http"


def session_cookie_name(handler):
    # The __Host- prefix is accepted only for Secure cookies. Use a separate
    # name on HTTP so an insecure cookie cannot shadow or replace the HTTPS one.
    return SESSION_COOKIE if request_scheme(handler) == "https" else HTTP_SESSION_COOKIE


def session_cookie_header(handler, token, max_age=SESSION_TTL):
    name = session_cookie_name(handler)
    secure = "; Secure" if name == SESSION_COOKIE else ""
    return "%s=%s; Path=/; HttpOnly; SameSite=Strict; Max-Age=%d%s" % (
        name, token, max_age, secure
    )


def session_from_request(handler):
    raw = handler.headers.get("Cookie", "")
    expected_name = session_cookie_name(handler)
    token = None
    for part in raw.split(";"):
        name, sep, value = part.strip().partition("=")
        if sep and name == expected_name:
            token = value
            break
    if not token:
        return None
    item = SESSIONS.get(token)
    if not item or item["expires"] <= time.time():
        if item:
            SESSIONS.pop(token, None)
        return None
    item["expires"] = time.time() + SESSION_TTL
    return item


def set_session_cookie(handler, token):
    handler.send_header("Set-Cookie", session_cookie_header(handler, token))


def clear_session_cookie(handler):
    handler.send_header("Set-Cookie", session_cookie_header(handler, "", 0))


def require_teacher(handler):
    session = session_from_request(handler)
    if not session:
        error_response(handler, 401, "teacher authentication required")
        return None
    return session


def login_allowed(handler):
    key = handler.client_address[0]
    now = time.time()
    recent = [t for t in LOGIN_FAILS.get(key, []) if now - t < 60]
    LOGIN_FAILS[key] = recent
    return len(recent) < 5


def record_login_failure(handler):
    key = handler.client_address[0]
    LOGIN_FAILS.setdefault(key, []).append(time.time())

def now_ms():
    import time
    return int(time.time() * 1000)

def uid():
    return uuid.uuid4().hex

def tenths(value):
    try:
        d = Decimal(str(value if value is not None else 0))
        return int((d * 10).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
    except Exception:
        raise ValueError("invalid point value")

def pts(value):
    n = int(value or 0)
    return n / 10 if n % 10 else n // 10

def as_bool(value):
    return 1 if bool(value) else 0

def connect():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA foreign_keys = ON")
    con.execute("PRAGMA journal_mode = WAL")
    con.execute("PRAGMA busy_timeout = 10000")
    con.executescript(SCHEMA)
    return con

def row_student(r):
    return {
        "sid": r["sid"], "name": r["name"], "groupId": r["group_id"],
        "createdAt": r["created_at"], "avatar": r["avatar"],
    }

def row_group(r):
    return {
        "id": r["id"], "name": r["name"], "type": r["type"],
        "badge": r["badge"], "createdAt": r["created_at"],
        "archived": bool(r["archived"]),
    }

def row_record(r):
    return {
        "id": r["id"], "ts": r["ts"], "kind": r["kind"], "dim": r["dim"],
        "delta": pts(r["delta_tenths"]), "reason": r["reason"],
        "sid": r["sid"], "gid": r["gid"], "roundId": r["round_id"],
        "batch": r["batch"], "operator": r["operator"], "src": r["src"],
        "reversed": bool(r["reversed"]), "manualSet": bool(r["manual_set"]),
        "zeroMark": bool(r["zero_mark"]),
    }

def row_shop(r):
    return {
        "id": r["id"], "name": r["name"], "cost": pts(r["cost_tenths"]),
        "stock": r["stock"], "img": r["img"], "desc": r["description"],
        "enabled": bool(r["enabled"]),
    }

def row_redeem(r):
    return {
        "id": r["id"], "ts": r["ts"], "sid": r["sid"], "itemId": r["item_id"],
        "name": r["name"], "cost": pts(r["cost_tenths"]),
        "status": r["status"], "roundId": r["round_id"],
    }

def row_prize(r):
    return {
        "id": r["id"], "name": r["name"], "cost": pts(r["cost_tenths"]),
        "honor": pts(r["honor_tenths"]), "scope": r["scope"],
        "enabled": bool(r["enabled"]),
    }

def row_draw(r):
    return {
        "id": r["id"], "ts": r["ts"], "gid": r["gid"],
        "groupName": r["group_name"], "prizeName": r["prize_name"],
        "cost": pts(r["cost_tenths"]), "honor": pts(r["honor_tenths"]),
        "roundId": r["round_id"],
        "memberNames": json.loads(r["member_names_json"] or "[]"),
    }

def row_wish(r):
    return {
        "id": r["id"], "ts": r["ts"], "sid": r["sid"], "text": r["text"],
        "status": r["status"], "reply": r["reply"], "doneAt": r["done_at"],
        "source": r["source"], "drawn": bool(r["drawn"]),
        "drawnAt": r["drawn_at"], "drawnRoundId": r["drawn_round_id"],
    }

def row_round(r, con):
    snap = con.execute(
        "SELECT gid,name,pts_tenths,type FROM round_snapshots WHERE round_id=? ORDER BY rowid",
        (r["id"],),
    ).fetchall()
    return {
        "id": r["id"], "seq": r["seq"], "name": r["name"],
        "startAt": r["start_at"], "status": r["status"],
        "closedAt": r["closed_at"],
        "snapshot": [
            {"gid": x["gid"], "name": x["name"], "pts": pts(x["pts_tenths"]), "type": x["type"]}
            for x in snap
        ] or None,
    }

def row_meta(r):
    return {
        "id": r["id"], "className": r["class_name"], "termName": r["term_name"],
        "cycleWeeks": r["cycle_weeks"], "dataState": r["data_state"],
        "plusReasons": json.loads(r["plus_reasons_json"] or "[]"),
        "minusReasons": json.loads(r["minus_reasons_json"] or "[]"),
    }

def read_state(con):
    return {
        "students": [row_student(r) for r in con.execute("SELECT * FROM students ORDER BY rowid")],
        "groups": [row_group(r) for r in con.execute("SELECT * FROM groups_ ORDER BY rowid")],
        "records": [row_record(r) for r in con.execute("SELECT * FROM records ORDER BY ts,id")],
        "shop": [row_shop(r) for r in con.execute("SELECT * FROM shop ORDER BY rowid")],
        "redeems": [row_redeem(r) for r in con.execute("SELECT * FROM redeems ORDER BY ts,id")],
        "prizes": [row_prize(r) for r in con.execute("SELECT * FROM prizes ORDER BY rowid")],
        "draws": [row_draw(r) for r in con.execute("SELECT * FROM draws ORDER BY ts,id")],
        "wishes": [row_wish(r) for r in con.execute("SELECT * FROM wishes ORDER BY ts,id")],
        "rounds": [row_round(r, con) for r in con.execute("SELECT * FROM rounds ORDER BY seq,id")],
        "meta": [row_meta(r) for r in con.execute("SELECT * FROM settings ORDER BY rowid")],
    }

def is_initialized(con):
    row = con.execute("SELECT value FROM app_state WHERE key='initialized'").fetchone()
    return row is not None and row["value"] == "1"

def mark_initialized(con):
    con.execute(
        "INSERT INTO app_state(key,value) VALUES('initialized','1') "
        "ON CONFLICT(key) DO UPDATE SET value='1'"
    )

def clear_all(con):
    con.execute("DELETE FROM round_snapshots")
    for table in ("records","redeems","draws","wishes","rounds","shop","prizes","students","groups_","settings"):
        con.execute(f"DELETE FROM {table}")

def insert_student(con, o):
    con.execute(
        "INSERT OR REPLACE INTO students(sid,name,group_id,created_at,avatar) VALUES(?,?,?,?,?)",
        (o.get("sid"), o.get("name",""), o.get("groupId"), o.get("createdAt") or now_ms(), o.get("avatar")),
    )

def insert_group(con, o):
    con.execute(
        "INSERT OR REPLACE INTO groups_(id,name,type,badge,created_at,archived) VALUES(?,?,?,?,?,?)",
        (o.get("id"), o.get("name",""), o.get("type","team"), o.get("badge"),
         o.get("createdAt") or now_ms(), as_bool(o.get("archived"))),
    )

def insert_record(con, o):
    con.execute(
        """INSERT OR REPLACE INTO records
        (id,ts,kind,dim,delta_tenths,reason,sid,gid,round_id,batch,operator,src,reversed,manual_set,zero_mark)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (o.get("id"), o.get("ts") or now_ms(), o.get("kind","score"), o.get("dim","personal"),
         tenths(o.get("delta",0)), o.get("reason",""), o.get("sid"), o.get("gid"),
         o.get("roundId"), o.get("batch"), o.get("operator"), o.get("src"),
         as_bool(o.get("reversed")), as_bool(o.get("manualSet")), as_bool(o.get("zeroMark"))),
    )

def insert_shop(con, o):
    con.execute(
        """INSERT OR REPLACE INTO shop
        (id,name,cost_tenths,stock,img,description,enabled)
        VALUES(?,?,?,?,?,?,?)""",
        (o.get("id"), o.get("name",""), tenths(o.get("cost",0)), o.get("stock"),
         o.get("img"), o.get("desc"), as_bool(o.get("enabled", True))),
    )

def insert_redeem(con, o):
    con.execute(
        """INSERT OR REPLACE INTO redeems
        (id,ts,sid,item_id,name,cost_tenths,status,round_id)
        VALUES(?,?,?,?,?,?,?,?)""",
        (o.get("id"), o.get("ts") or now_ms(), o.get("sid"), o.get("itemId"),
         o.get("name",""), tenths(o.get("cost",0)), o.get("status","pending"), o.get("roundId")),
    )

def insert_prize(con, o):
    con.execute(
        """INSERT OR REPLACE INTO prizes
        (id,name,cost_tenths,honor_tenths,scope,enabled)
        VALUES(?,?,?,?,?,?)""",
        (o.get("id"), o.get("name",""), tenths(o.get("cost",0)),
         tenths(o.get("honor",0)), o.get("scope","all"), as_bool(o.get("enabled",True))),
    )

def insert_draw(con, o):
    con.execute(
        """INSERT OR REPLACE INTO draws
        (id,ts,gid,group_name,prize_name,cost_tenths,honor_tenths,round_id,member_names_json)
        VALUES(?,?,?,?,?,?,?,?,?)""",
        (o.get("id"), o.get("ts") or now_ms(), o.get("gid"), o.get("groupName",""),
         o.get("prizeName",""), tenths(o.get("cost",0)), tenths(o.get("honor",0)),
         o.get("roundId"), json.dumps(o.get("memberNames") or [], ensure_ascii=False)),
    )

def insert_wish(con, o):
    con.execute(
        """INSERT OR REPLACE INTO wishes
        (id,ts,sid,text,status,reply,done_at,source,drawn,drawn_at,drawn_round_id)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
        (o.get("id"), o.get("ts") or now_ms(), o.get("sid"), o.get("text",""),
         o.get("status","new"), o.get("reply"), o.get("doneAt"), o.get("source"),
         as_bool(o.get("drawn")), o.get("drawnAt"), o.get("drawnRoundId")),
    )

def insert_round(con, o):
    con.execute(
        """INSERT OR REPLACE INTO rounds(id,seq,name,start_at,status,closed_at)
        VALUES(?,?,?,?,?,?)""",
        (o.get("id"), o.get("seq",1), o.get("name",""), o.get("startAt") or now_ms(),
         o.get("status","active"), o.get("closedAt")),
    )
    con.execute("DELETE FROM round_snapshots WHERE round_id=?", (o.get("id"),))
    for x in o.get("snapshot") or []:
        con.execute(
            """INSERT OR REPLACE INTO round_snapshots
            (round_id,gid,name,pts_tenths,type) VALUES(?,?,?,?,?)""",
            (o.get("id"), x.get("gid"), x.get("name",""), tenths(x.get("pts",0)), x.get("type","team")),
        )

def insert_meta(con, o):
    con.execute(
        """INSERT OR REPLACE INTO settings
        (id,class_name,term_name,pin,cycle_weeks,data_state,plus_reasons_json,minus_reasons_json)
        VALUES(?,?,?,?,?,?,?,?)""",
        (o.get("id","settings"), o.get("className","初中班级"), o.get("termName","2026 秋季学期"),
         o.get("pin","2026"), int(o.get("cycleWeeks",2)), o.get("dataState","real"),
         json.dumps(o.get("plusReasons") or [], ensure_ascii=False),
         json.dumps(o.get("minusReasons") or [], ensure_ascii=False)),
    )

INSERTERS = {
    "students": insert_student, "groups": insert_group, "records": insert_record,
    "shop": insert_shop, "redeems": insert_redeem, "prizes": insert_prize,
    "draws": insert_draw, "wishes": insert_wish, "rounds": insert_round, "meta": insert_meta,
}

TABLE_NAMES = {
    "students":"students", "groups":"groups_", "records":"records", "shop":"shop",
    "redeems":"redeems", "prizes":"prizes", "draws":"draws", "wishes":"wishes",
    "rounds":"rounds", "meta":"settings",
}

def replace_state(con, tables):
    clear_all(con)
    for store in STORES:
        for row in tables.get(store) or []:
            INSERTERS[store](con, row)
    mark_initialized(con)

def seed_defaults(con):
    ts = now_ms()
    students = []
    groups = []
    n = 0
    for gi, (gname, names) in enumerate(ROSTER):
        gid = f"G{gi+1}"
        groups.append({
            "id":gid, "name":gname, "type":"team", "badge":BADGES[gi % len(BADGES)],
            "createdAt":ts, "archived":False
        })
        for name in names:
            n += 1
            students.append({"sid":f"S{n:02d}","name":name,"groupId":gid,"createdAt":ts})
    for si, name in enumerate(SOLO_NAMES):
        n += 1
        gid = f"D{si+1}"
        groups.append({
            "id":gid, "name":name+" · 独立小队", "type":"solo",
            "badge":BADGES[(si+2) % len(BADGES)], "createdAt":ts, "archived":False
        })
        students.append({"sid":f"S{n:02d}","name":name,"groupId":gid,"createdAt":ts})
    tables = {
        "students": students,
        "groups": groups,
        "records": [],
        "shop": [
            {"id":uid(),"name":"拼豆材料包","cost":30,"stock":-1,"img":"","desc":"经典拼豆 DIY 套装","enabled":True},
            {"id":uid(),"name":"中性笔礼盒","cost":20,"stock":-1,"img":"","desc":"黑蓝红三色中性笔","enabled":True},
        ],
        "redeems": [], "draws": [], "wishes": [],
        "prizes": [
            {"id":uid(),"name":"免写一次作业券","cost":5,"honor":0,"scope":"one","enabled":True},
            {"id":uid(),"name":"奖励金币 +3","cost":8,"honor":3,"scope":"all","enabled":True},
            {"id":uid(),"name":"优先挑选座位","cost":6,"honor":0,"scope":"one","enabled":True},
            {"id":uid(),"name":"奖励金币 +5","cost":12,"honor":5,"scope":"all","enabled":True},
            {"id":uid(),"name":"与老师合影留念","cost":10,"honor":0,"scope":"one","enabled":True},
            {"id":uid(),"name":"学院小零食一份","cost":7,"honor":0,"scope":"one","enabled":True},
        ],
        "rounds": [{"id":"R1","seq":1,"name":"第 1 轮 PK","startAt":ts,"status":"active","snapshot":None}],
        "meta": [{
            "id":"settings","className":"初中班级","termName":"2026 秋季学期","pin":"legacy-disabled",
            "cycleWeeks":2,"dataState":"real",
            "plusReasons":["课堂积极发言","作业优秀","课堂展示","遵守纪律","主动助人","卫生优秀"],
            "minusReasons":["上课讲话","作业迟交","课堂走神","扰乱纪律","卫生不合格"],
        }],
    }
    replace_state(con, tables)

def delete_row(con, store, key):
    table = TABLE_NAMES[store]
    keycol = "sid" if store == "students" else "id"
    con.execute(f"DELETE FROM {table} WHERE {keycol}=?", (key,))

def apply_batch(con, operations):
    for op in operations:
        store = op.get("store")
        if store not in STORES:
            raise ValueError("unknown store")
        kind = op.get("op")
        if kind == "put":
            INSERTERS[store](con, op.get("value") or {})
        elif kind == "delete":
            delete_row(con, store, op.get("key"))
        else:
            raise ValueError("unknown operation")

def json_response(handler, status, payload, extra_headers=None):
    raw = json.dumps(payload, ensure_ascii=False, separators=(",",":")).encode("utf-8")
    handler.send_response(status)
    handler.send_header("Content-Type","application/json; charset=utf-8")
    handler.send_header("Cache-Control","no-store")
    for key, value in (extra_headers or []):
        handler.send_header(key, value)
    handler.send_header("Content-Length", str(len(raw)))
    handler.end_headers()
    handler.wfile.write(raw)

def error_response(handler, status, message):
    json_response(handler, status, {"ok":False,"error":message})

def read_json(handler):
    length = int(handler.headers.get("Content-Length","0"))
    if length > 25 * 1024 * 1024:
        raise ValueError("request too large")
    raw = handler.rfile.read(length)
    if not raw:
        return {}
    return json.loads(raw.decode("utf-8"))

def safe_backup():
    backup = DB_PATH.with_name(DB_PATH.stem + "-backup-" + str(now_ms()) + ".db")
    src = connect()
    dst = sqlite3.connect(backup)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return backup

class Handler(SimpleHTTPRequestHandler):
    server_version = "MagicRewards/1.0"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path = urlparse(self.path).path
        if path == "/api/health":
            json_response(self, 200, {"ok":True,"service":"magic-rewards","db":str(DB_PATH.name)})
            return
        if path == "/api/auth/status":
            json_response(self, 200, {"ok": True, "authenticated": bool(session_from_request(self))})
            return
        if path == "/api/state":
            try:
                con = connect()
                state = read_state(con)
                initialized = is_initialized(con)
                con.close()
                json_response(self, 200, {"ok":True,"initialized":initialized,"tables":state})
            except Exception as e:
                error_response(self, 500, str(e))
            return
        if path == "/api/backup":
            if not require_teacher(self):
                return
            try:
                backup = safe_backup()
                json_response(self, 200, {"ok":True,"path":backup.name})
            except Exception as e:
                error_response(self, 500, str(e))
            return
        super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = read_json(self)
            con = connect()
            if path == "/api/auth/login":
                if not login_allowed(self):
                    error_response(self, 429, "too many failed login attempts; try again later")
                    con.close()
                    return
                password = body.get("password")
                encoded = load_password_hash()
                if not encoded:
                    error_response(self, 503, "teacher password is not configured; run set_teacher_password.py")
                    con.close()
                    return
                if not isinstance(password, str) or not verify_password(password, encoded):
                    record_login_failure(self)
                    error_response(self, 401, "invalid teacher password")
                    con.close()
                    return
                token = secrets.token_urlsafe(32)
                SESSIONS[token] = {"created": time.time(), "expires": time.time() + SESSION_TTL}
                cookie = session_cookie_header(self, token)
                con.close()
                json_response(self, 200, {"ok": True, "authenticated": True}, [("Set-Cookie", cookie)])
                return

            if path == "/api/auth/logout":
                raw = self.headers.get("Cookie", "")
                expected_cookie_name = session_cookie_name(self)
                for part in raw.split(";"):
                    name, sep, value = part.strip().partition("=")
                    if sep and name == expected_cookie_name:
                        SESSIONS.pop(value, None)
                cookie = session_cookie_header(self, "", 0)
                con.close()
                json_response(self, 200, {"ok": True, "authenticated": False}, [("Set-Cookie", cookie)])
                return

            if path == "/api/auth/change-password":
                if not require_teacher(self):
                    con.close()
                    return
                current = body.get("currentPassword")
                new = body.get("newPassword")
                encoded = load_password_hash()
                if not encoded or not isinstance(current, str) or not verify_password(current, encoded):
                    con.close()
                    error_response(self, 401, "current password is incorrect")
                    return
                save_password_hash(hash_password(new))
                con.close()
                json_response(self, 200, {"ok": True})
                return

            if path == "/api/bootstrap":
                con.execute("BEGIN IMMEDIATE")
                if not is_initialized(con):
                    tables = body.get("tables") or {}
                    has_legacy = any(tables.get(s) for s in STORES if s in tables)
                    if has_legacy:
                        replace_state(con, tables)
                        migrated = True
                    else:
                        seed_defaults(con)
                        migrated = False
                    con.commit()
                else:
                    migrated = False
                state = read_state(con)
                con.close()
                json_response(self, 200, {"ok":True,"migrated":migrated,"tables":state})
                return

            if path == "/api/student-wish":
                sid = body.get("sid")
                wish_text = str(body.get("text") or "").strip()
                if not sid or len(wish_text) == 0 or len(wish_text) > 500:
                    raise ValueError("student wish requires a valid sid and 1-500 characters")
                student = con.execute("SELECT sid FROM students WHERE sid=?", (sid,)).fetchone()
                if not student:
                    raise ValueError("student not found")
                w = {
                    "id": uid(), "ts": now_ms(), "sid": sid, "text": wish_text,
                    "status": "new", "reply": "", "doneAt": None, "source": "student",
                    "drawn": False, "drawnAt": None, "drawnRoundId": None,
                }
                insert_wish(con, w)
                con.commit()
                con.close()
                json_response(self, 200, {"ok": True, "wish": w})
                return

            if path == "/api/batch":
                if not require_teacher(self):
                    con.close()
                    return
                ops = body.get("operations")
                if not isinstance(ops, list) or len(ops) > 5000:
                    raise ValueError("operations must be an array with at most 5000 items")
                con.execute("BEGIN IMMEDIATE")
                apply_batch(con, ops)
                mark_initialized(con)
                con.commit()
                con.close()
                json_response(self, 200, {"ok":True,"count":len(ops)})
                return

            if path == "/api/replace":
                if not require_teacher(self):
                    con.close()
                    return
                tables = body.get("tables")
                if not isinstance(tables, dict):
                    raise ValueError("tables must be an object")
                con.execute("BEGIN IMMEDIATE")
                replace_state(con, tables)
                con.commit()
                con.close()
                json_response(self, 200, {"ok":True})
                return

            if path == "/api/redeem":
                if not require_teacher(self):
                    con.close()
                    return
                result = redeem_transaction(con, body)
                con.close()
                json_response(self, 200, {"ok":True,"result":result})
                return

            error_response(self, 404, "unknown api endpoint")
        except sqlite3.IntegrityError as e:
            try:
                con.rollback()
                con.close()
            except Exception:
                pass
            error_response(self, 409, str(e))
        except Exception as e:
            try:
                con.rollback()
                con.close()
            except Exception:
                pass
            error_response(self, 400, str(e))

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s\n" % (self.log_date_time_string(), fmt % args))

def redeem_transaction(con, body):
    sid = body.get("sid")
    item_id = body.get("itemId")
    operator = body.get("operator") or "teacher"
    if not sid or not item_id:
        raise ValueError("sid and itemId are required")
    con.execute("BEGIN IMMEDIATE")
    student = con.execute("SELECT sid,name,group_id FROM students WHERE sid=?", (sid,)).fetchone()
    item = con.execute("SELECT * FROM shop WHERE id=?", (item_id,)).fetchone()
    if not student or not item:
        raise ValueError("student or item not found")
    balance = con.execute(
        """SELECT COALESCE(SUM(delta_tenths),0) FROM records
           WHERE sid=? AND kind='score' AND dim='honor'""", (sid,)
    ).fetchone()[0]
    cost = item["cost_tenths"]
    if balance < cost:
        raise ValueError("insufficient honor balance")
    if item["stock"] == 0:
        raise ValueError("item is sold out")
    ts = now_ms()
    rid = uid()
    rec_id = uid()
    batch = uid()
    round_id = body.get("roundId")
    con.execute(
        """INSERT INTO records
        (id,ts,kind,dim,delta_tenths,reason,sid,gid,round_id,batch,operator,src,reversed,manual_set,zero_mark)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0,0,0)""",
        (rec_id,ts,"score","honor",-cost,"兑换商品："+item["name"],sid,student["group_id"],round_id,batch,operator,"redeem"),
    )
    con.execute(
        """INSERT INTO redeems(id,ts,sid,item_id,name,cost_tenths,status,round_id)
           VALUES(?,?,?,?,?,?,?,?)""",
        (rid,ts,sid,item_id,item["name"],cost,"pending",round_id),
    )
    if item["stock"] is not None and item["stock"] >= 0:
        con.execute("UPDATE shop SET stock=? WHERE id=?", (max(0,item["stock"]-1),item_id))
    con.commit()
    return {
        "record": row_record(con.execute("SELECT * FROM records WHERE id=?", (rec_id,)).fetchone()),
        "redeem": row_redeem(con.execute("SELECT * FROM redeems WHERE id=?", (rid,)).fetchone()),
        "shop": row_shop(con.execute("SELECT * FROM shop WHERE id=?", (item_id,)).fetchone()),
    }

def main():
    print(f"Magic Rewards server: http://{HOST}:{PORT}/")
    print(f"SQLite database: {DB_PATH}")
    with ThreadingHTTPServer((HOST, PORT), Handler) as httpd:
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")

if __name__ == "__main__":
    main()
