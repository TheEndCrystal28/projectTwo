#!/usr/bin/env python3
"""Unit tests for the province puzzle room state machine.

Run:
    python3 games/china-province-puzzle/test_multiplayer.py
"""
import time
import unittest

import server


def make_room():
    return {
        "code": "123456",
        "host_token": "host",
        "status": "running",
        "time_limit": 60,
        "started_at": time.time() - 10,
        "deadline": time.time() + 50,
        "ended_at": None,
        "end_reason": None,
        "last_activity": time.time(),
        "players": {
            "a": {
                "id": "a", "token": "a-token", "name": "Alpha",
                "placed_names": ["安徽", "福建"], "finished": False,
                "finish_seconds": None
            },
            "b": {
                "id": "b", "token": "b-token", "name": "Beta",
                "placed_names": ["安徽"], "finished": False,
                "finish_seconds": None
            }
        }
    }


class RoomStateTests(unittest.TestCase):
    def test_leaderboard_sorts_by_progress(self):
        room = make_room()
        state = server.room_snapshot(room, "host")
        self.assertEqual([p["name"] for p in state["players"]], ["Alpha", "Beta"])
        self.assertEqual([p["placed"] for p in state["players"]], [2, 1])

    def test_finished_time_is_reported(self):
        room = make_room()
        room["players"]["a"]["placed_names"] = sorted(server.PROVINCES)
        room["players"]["a"]["finished"] = True
        room["players"]["a"]["finish_seconds"] = 42
        state = server.room_snapshot(room, "host")
        self.assertEqual(state["players"][0]["finish_time"], "00:42")

    def test_match_ends_when_every_player_finishes(self):
        room = make_room()
        for player in room["players"].values():
            player["placed_names"] = list(server.PROVINCES)
            player["finished"] = True
            player["finish_seconds"] = 30
        server.update_room(room)
        self.assertEqual(room["status"], "finished")
        self.assertEqual(room["end_reason"], "all_finished")

    def test_match_ends_when_time_expires(self):
        room = make_room()
        room["deadline"] = time.time() - 1
        server.update_room(room)
        self.assertEqual(room["status"], "finished")
        self.assertEqual(room["end_reason"], "time_limit")
        self.assertEqual(server.room_snapshot(room, "host")["remaining_seconds"], 0)

    def test_player_only_receives_own_restore_data(self):
        room = make_room()
        state = server.room_snapshot(room, "a-token")
        self.assertEqual(state["your_placed_names"], ["安徽", "福建"])
        self.assertNotIn("placed_names", state["players"][0])


if __name__ == "__main__":
    unittest.main()
