#!/usr/bin/env python3
"""Room server for the China province puzzle multiplayer mode.

Run from the repository root:
    python3 games/china-province-puzzle/server.py

The server uses only the Python standard library and serves the game files too.
"""
from __future__ import annotations

import json
import math
import os
import secrets
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

ROOT = Path(__file__).resolve().parents[2]
HOST = os.environ.get("PROVINCE_SERVER_HOST", "0.0.0.0")
PORT = int(os.environ.get("PROVINCE_SERVER_PORT", "8765"))
ROOMS = {}
LOCK = threading.RLock()
ROOM_TTL = 10 * 60
PLAYER_TTL = 6
PROVINCES = set([
    "安徽", "福建", "甘肃", "广东", "贵州", "海南", "河北", "黑龙江",
    "河南", "湖北", "湖南", "江苏", "江西", "吉林", "辽宁", "青海",
    "陕西", "山东", "山西", "四川", "云南", "浙江", "台湾", "广西",
    "内蒙古", "宁夏", "西藏", "新疆", "北京", "重庆", "上海", "天津",
    "香港", "澳门"
])


def clean_name(value):
    value = str(value or "").strip()
    value = "".join(ch for ch in value if ch.isalnum() or ch in " _-·")
    return value[:20].strip()


def update_room(room):
    now = time.time()
    if room["status"] == "running" and now >= room["deadline"]:
        room["status"] = "finished"
        room["end_reason"] = "time_limit"
        room["ended_at"] = now
    if (room["status"] == "running" and room["players"] and
            all(p["finished"] for p in room["players"].values())):
        room["status"] = "finished"
        room["end_reason"] = "all_finished"
        room["ended_at"] = now


def format_seconds(value):
    if value is None:
        return None
    value = max(0, int(value))
    return "%02d:%02d" % (value // 60, value % 60)


def room_snapshot(room, viewer=None):
    update_room(room)
    now = time.time()
    remaining = None
    if room["status"] == "running":
        remaining = max(0, int(math.ceil(room["deadline"] - now)))
    elif room["status"] == "finished" and room["end_reason"] == "time_limit":
        remaining = 0
    players = []
    for player in room["players"].values():
        finish_seconds = player["finish_seconds"]
        players.append({
            "id": player["id"],
            "name": player["name"],
            "placed": len(player["placed_names"]),
            "finished": player["finished"],
            "finish_seconds": finish_seconds,
            "finish_time": format_seconds(finish_seconds),
            "placed_names": player["placed_names"]
        })
    players.sort(key=lambda p: (
        -p["placed"],
        0 if p["finished"] else 1,
        p["finish_seconds"] if p["finish_seconds"] is not None else 10 ** 9,
        p["name"].lower()
    ))
    for index, player in enumerate(players):
        player["rank"] = index + 1
        if viewer != "host":
            player.pop("placed_names", None)
    result = {
        "code": room["code"],
        "status": room["status"],
        "time_limit": room["time_limit"],
        "remaining_seconds": remaining,
        "end_reason": room["end_reason"],
        "players": players,
        "player_count": len(players),
        "finished_count": sum(1 for p in players if p["finished"])
    }
    if viewer and viewer != "host":
        own = next((p for p in room["players"].values()
                    if p["token"] == viewer), None)
        result["your_placed_names"] = own["placed_names"] if own else []
    return result


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, fmt, *args):
        message = fmt % args
        if "?" in message:
            message = message.split("?", 1)[0] + " [query redacted]"
        print("[province-server] " + message)

    def send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if length < 0 or length > 16384:
                return None
            raw = self.rfile.read(length) if length else b"{}"
            return json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return None

    def do_GET(self):
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/rooms/"):
            return super().do_GET()
        code = parsed.path.rsplit("/", 1)[-1].upper()
        query = parse_qs(parsed.query)
        token = query.get("token", [""])[0]
        role = query.get("role", ["player"])[0]
        with LOCK:
            room = ROOMS.get(code)
            if not room:
                return self.send_json(404, {"error": "房间不存在或已过期。"})
            if role == "host":
                if not secrets.compare_digest(token, room["host_token"]):
                    return self.send_json(403, {"error": "主持人身份验证失败。"})
                viewer = "host"
            else:
                player = next((p for p in room["players"].values()
                               if secrets.compare_digest(token, p["token"])), None)
                if not player:
                    return self.send_json(403, {"error": "玩家身份验证失败。"})
                viewer = token
            room["last_activity"] = time.time()
            if viewer != "host":
                player["last_seen"] = room["last_activity"]
            return self.send_json(200, room_snapshot(room, viewer))

    def do_POST(self):
        parsed = urlparse(self.path)
        data = self.read_json()
        if not isinstance(data, dict):
            return self.send_json(400, {"error": "请求数据格式无效。"})
        path = parsed.path.rstrip("/")

        if path == "/api/rooms":
            try:
                limit = int(data.get("time_limit", 180))
            except (TypeError, ValueError):
                limit = 180
            limit = max(30, min(3600, limit))
            with LOCK:
                code = None
                for unused in range(20):
                    candidate = "%06d" % secrets.randbelow(1000000)
                    if candidate not in ROOMS:
                        code = candidate
                        break
                if code is None:
                    return self.send_json(503, {"error": "暂时无法创建房间，请稍后重试。"})
                room = {
                    "code": code,
                    "host_token": secrets.token_urlsafe(32),
                    "status": "waiting",
                    "time_limit": limit,
                    "started_at": None,
                    "deadline": None,
                    "ended_at": None,
                    "end_reason": None,
                    "players": {},
                    "last_activity": time.time()
                }
                ROOMS[code] = room
                return self.send_json(201, {
                    "code": code,
                    "host_token": room["host_token"],
                    "time_limit": limit
                })

        parts = path.split("/")
        if len(parts) < 4 or parts[1] != "api" or parts[2] != "rooms":
            return self.send_json(404, {"error": "请求的接口不存在。"})
        code = parts[3].upper()
        action = parts[4] if len(parts) > 4 else ""
        with LOCK:
            room = ROOMS.get(code)
            if not room:
                return self.send_json(404, {"error": "房间不存在或已过期。"})
            update_room(room)
            room["last_activity"] = time.time()

            if action == "join":
                if room["status"] != "waiting":
                    return self.send_json(409, {"error": "比赛已经开始，无法加入。"})
                name = clean_name(data.get("name"))
                if not name:
                    return self.send_json(400, {"error": "请输入玩家昵称。"})
                if len(room["players"]) >= 100:
                    return self.send_json(409, {"error": "房间人数已满。"})
                player_id = secrets.token_hex(8)
                token = secrets.token_urlsafe(32)
                room["players"][player_id] = {
                    "id": player_id,
                    "token": token,
                    "name": name,
                    "placed_names": [],
                    "finished": False,
                    "finish_seconds": None,
                    "last_seen": time.time()
                }
                return self.send_json(201, {
                    "player_id": player_id,
                    "player_token": token,
                    "name": name
                })

            if action == "start":
                if not secrets.compare_digest(str(data.get("host_token", "")),
                                              room["host_token"]):
                    return self.send_json(403, {"error": "主持人身份验证失败。"})
                if room["status"] != "waiting":
                    return self.send_json(409, {"error": "比赛已经开始。"})
                if not room["players"]:
                    return self.send_json(409, {"error": "至少需要一名玩家加入后才能开始比赛。"})
                room["status"] = "running"
                room["started_at"] = time.time()
                room["deadline"] = room["started_at"] + room["time_limit"]
                return self.send_json(200, room_snapshot(room, "host"))

            if action == "progress":
                token = str(data.get("player_token", ""))
                player = next((p for p in room["players"].values()
                               if secrets.compare_digest(token, p["token"])), None)
                if not player:
                    return self.send_json(403, {"error": "玩家身份验证失败。"})
                if room["status"] != "running":
                    return self.send_json(409, {"error": "比赛尚未开始或已经结束。"})
                names = data.get("placed_names", [])
                if not isinstance(names, list):
                    names = []
                valid = []
                for name in names:
                    if isinstance(name, str) and name in PROVINCES and name not in valid:
                        valid.append(name)
                player["placed_names"] = valid
                player["last_seen"] = time.time()
                if len(valid) == len(PROVINCES) and not player["finished"]:
                    player["finished"] = True
                    player["finish_seconds"] = max(0, int(time.time() - room["started_at"]))
                update_room(room)
                return self.send_json(200, room_snapshot(room, token))

            if action == "leave":
                token = str(data.get("player_token", ""))
                for player_id, player in list(room["players"].items()):
                    if secrets.compare_digest(token, player["token"]):
                        del room["players"][player_id]
                        return self.send_json(200, {"ok": True})
                return self.send_json(403, {"error": "玩家身份验证失败。"})

        return self.send_json(404, {"error": "请求的接口不存在。"})


def expire_inactive_rooms(now=None):
    if now is None:
        now = time.time()
    cutoff = now - ROOM_TTL
    removed = []
    with LOCK:
        for code, room in list(ROOMS.items()):
            for player_id, player in list(room["players"].items()):
                if now - player.get("last_seen", now) > PLAYER_TTL:
                    del room["players"][player_id]
            update_room(room)
            if room["last_activity"] < cutoff:
                del ROOMS[code]
                removed.append(code)
    return removed


def cleanup_rooms():
    while True:
        time.sleep(2)
        expire_inactive_rooms()


def main():
    threading.Thread(target=cleanup_rooms, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("中国省份拼图多人房间服务已启动：http://%s:%d" % (HOST, PORT))
    print("主持人请访问 /games/china-province-puzzle/multiplayer.html 创建房间。")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping province puzzle server.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
