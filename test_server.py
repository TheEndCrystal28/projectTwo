#!/usr/bin/env python3
"""Small SQLite/API regression test for the migration layer."""
import http.cookiejar
import json
import ssl
import subprocess
import tempfile
import threading
import urllib.request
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
def test_http_https_auth_cookies():
    """Exercise real HTTP and TLS requests through the same API handler."""
    old_db = server.DB_PATH
    old_auth = server.AUTH_PATH
    old_sessions = dict(server.SESSIONS)
    httpd = None
    httpsd = None
    threads = []
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        server.DB_PATH = root / "auth-test.db"
        server.AUTH_PATH = root / "teacher-auth.json"
        server.SESSIONS.clear()
        con = server.connect()
        server.seed_defaults(con)
        con.close()
        server.save_password_hash(server.hash_password("test-password-123"))

        cert = root / "localhost.pem"
        key = root / "localhost-key.pem"
        subprocess.run([
            "openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
            "-keyout", str(key), "-out", str(cert), "-days", "1",
            "-subj", "/CN=localhost"
        ], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        try:
            httpd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            httpsd = server.ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
            tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            tls.load_cert_chain(str(cert), str(key))
            httpsd.socket = tls.wrap_socket(httpsd.socket, server_side=True)

            for daemon in (httpd, httpsd):
                thread = threading.Thread(target=daemon.serve_forever)
                thread.daemon = True
                thread.start()
                threads.append(thread)

            test_cases = [
                ("http", httpd.server_address[1], "MagicRewardsSession", False),
                ("https", httpsd.server_address[1], "__Host-MagicRewardsSession", True),
            ]
            for scheme, port, expected_name, expected_secure in test_cases:
                jar = http.cookiejar.CookieJar()
                context = ssl._create_unverified_context()
                opener = urllib.request.build_opener(
                    urllib.request.HTTPCookieProcessor(jar),
                    urllib.request.HTTPSHandler(context=context)
                )
                base = "%s://localhost:%d" % (scheme, port)
                login = urllib.request.Request(
                    base + "/api/auth/login",
                    data=json.dumps({"password": "test-password-123"}).encode("utf-8"),
                    headers={"Content-Type": "application/json", "X-Forwarded-Proto": scheme},
                    method="POST"
                )
                with opener.open(login, timeout=5) as response:
                    assert response.status == 200
                    assert json.loads(response.read().decode("utf-8"))["authenticated"]

                matching = [cookie for cookie in jar if cookie.name == expected_name]
                assert len(matching) == 1, "wrong cookie name for %s" % scheme
                assert matching[0].secure is expected_secure, "wrong Secure flag for %s" % scheme
                assert matching[0].path == "/"

                status = urllib.request.Request(
                    base + "/api/auth/status",
                    headers={"X-Forwarded-Proto": scheme}
                )
                with opener.open(status, timeout=5) as response:
                    assert json.loads(response.read().decode("utf-8"))["authenticated"], (
                        "%s session cookie was not accepted" % scheme
                    )

                logout = urllib.request.Request(
                    base + "/api/auth/logout",
                    data=b"{}",
                    headers={"Content-Type": "application/json", "X-Forwarded-Proto": scheme},
                    method="POST"
                )
                with opener.open(logout, timeout=5) as response:
                    assert response.status == 200
                    assert not json.loads(response.read().decode("utf-8"))["authenticated"]

                with opener.open(status, timeout=5) as response:
                    assert not json.loads(response.read().decode("utf-8"))["authenticated"], (
                        "%s logout did not invalidate the session" % scheme
                    )
        finally:
            for daemon in (httpsd, httpd):
                if daemon is not None:
                    daemon.shutdown()
                    daemon.server_close()
            for thread in threads:
                thread.join(timeout=5)
            server.DB_PATH = old_db
            server.AUTH_PATH = old_auth
            server.SESSIONS.clear()
            server.SESSIONS.update(old_sessions)

    print("HTTP/HTTPS auth cookie tests: OK")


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
    test_http_https_auth_cookies()
    print("server tests: OK")


if __name__ == "__main__":
    main()
