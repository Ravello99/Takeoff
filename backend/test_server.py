"""End-to-end tests for backend/server.py (standard library only).

    python3 -m unittest backend/test_server.py -v
"""
import hashlib
import http.client
import json
import sys
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
import server  # noqa: E402


class Client:
    def __init__(self, port):
        self.port = port
        self.cookie = None

    def req(self, method, path, body=None, raw=None, headers=None, csrf=True):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        h = dict(headers or {})
        if csrf and method != "GET":
            h["X-Vanguard"] = "1"
        if self.cookie:
            h["Cookie"] = self.cookie
        data = raw
        if body is not None:
            data = json.dumps(body).encode()
            h["Content-Type"] = "application/json"
        c.request(method, path, body=data, headers=h)
        r = c.getresponse()
        payload = r.read()
        sc = r.getheader("Set-Cookie")
        if sc:
            val = sc.split(";")[0]
            self.cookie = None if val.endswith("=") else val
        ctype = r.getheader("Content-Type") or ""
        out = json.loads(payload) if ctype.startswith("application/json") and payload else payload
        c.close()
        return r.status, out, r


class ServerTest(unittest.TestCase):
    def setUp(self):
        cls = self
        cls.tmp = tempfile.TemporaryDirectory()
        dist = Path(cls.tmp.name) / "dist"
        (dist / "assets").mkdir(parents=True)
        (dist / "index.html").write_text("<!doctype html><title>app</title>")
        (dist / "assets" / "app.js").write_text("console.log(1)")
        server.Handler.app = server.App(Path(cls.tmp.name) / "data", dist)
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self.tmp.cleanup()

    def test_full_flow(self):
        admin = Client(self.port)
        s, out, _ = admin.req("GET", "/api/status")
        self.assertEqual((s, out["setup_needed"], out["user"]), (200, True, None))

        # setup: validation, then admin created and signed in
        s, out, _ = admin.req("POST", "/api/setup", {"name": "Al", "email": "al@v.ca", "password": "short"})
        self.assertEqual(s, 400)
        s, out, _ = admin.req("POST", "/api/setup", {"name": "Al Admin", "email": "al@v.ca", "password": "correct horse"})
        self.assertEqual((s, out["user"]["role"]), (200, "admin"))
        self.assertIsNotNone(admin.cookie)
        # setup cannot run twice
        s, _, _ = Client(self.port).req("POST", "/api/setup", {"name": "X", "email": "x@v.ca", "password": "12345678"})
        self.assertEqual(s, 409)

        # CSRF guard: a write without the header is refused
        s, _, _ = admin.req("POST", "/api/projects", {"name": "X"}, csrf=False)
        self.assertEqual(s, 403)

        # invite a user; anonymous can read invite, accept it
        s, inv, _ = admin.req("POST", "/api/invites", {"email": "bob@v.ca"})
        self.assertEqual(s, 200)
        token = inv["path"].split("token=")[1]
        s, invs, _ = admin.req("GET", "/api/invites")
        self.assertEqual(len(invs["invites"]), 1)
        bob = Client(self.port)
        s, out, _ = bob.req("GET", f"/api/invites/{token}")
        self.assertEqual((s, out["email"]), (200, "bob@v.ca"))
        s, out, _ = bob.req("POST", f"/api/invites/{token}/accept", {"name": "Bob", "password": "bobpassword"})
        self.assertEqual((s, out["user"]["role"]), (200, "user"))
        # one-time link
        s, _, _ = Client(self.port).req("POST", f"/api/invites/{token}/accept", {"name": "Eve", "password": "evepassword"})
        self.assertEqual(s, 404)

        # non-admin cannot invite or list users
        self.assertEqual(bob.req("POST", "/api/invites", {"email": "c@v.ca"})[0], 403)
        self.assertEqual(bob.req("GET", "/api/users")[0], 403)
        # anonymous cannot list projects
        self.assertEqual(Client(self.port).req("GET", "/api/projects")[0], 401)

        # login / wrong password / lockout
        anon = Client(self.port)
        self.assertEqual(anon.req("POST", "/api/login", {"email": "bob@v.ca", "password": "nope"})[0], 401)
        s, out, _ = anon.req("POST", "/api/login", {"email": "BOB@v.ca", "password": "bobpassword"})
        self.assertEqual((s, out["user"]["name"]), (200, "Bob"))

        # projects
        s, p1, _ = bob.req("POST", "/api/projects", {"name": "Niagara Outlet — Boss"})
        self.assertEqual(s, 200)
        pid = p1["id"]
        s, out, _ = admin.req("GET", "/api/projects")
        self.assertEqual([p["name"] for p in out["projects"]], ["Niagara Outlet — Boss"])
        self.assertTrue(out["projects"][0]["can_delete"])   # admin can delete anyone's

        # takeoff data with optimistic version check
        s, ann, _ = bob.req("GET", f"/api/projects/{pid}/annotations")
        self.assertEqual((ann["version"], ann["payload"]), (0, None))
        s, out, _ = bob.req("PUT", f"/api/projects/{pid}/annotations", {"version": 0, "payload": {"shapes": [1]}})
        self.assertEqual((s, out["version"]), (200, 1))
        s, out, _ = admin.req("PUT", f"/api/projects/{pid}/annotations", {"version": 0, "payload": {"shapes": []}})
        self.assertEqual(s, 409)   # stale writer is refused
        s, ann, _ = admin.req("GET", f"/api/projects/{pid}/annotations")
        self.assertEqual((ann["version"], ann["payload"]["shapes"]), (1, [1]))


        # plan upload, dedupe, revisions, ETag caching, delete + blob GC
        pdf1, pdf2 = b"%PDF-1.4 one", b"%PDF-1.4 two"
        name = "A-101 Floor Plan.pdf"
        path = f"/api/projects/{pid}/pdfs/" + "A-101%20Floor%20Plan.pdf"
        s, out, _ = bob.req("PUT", path, raw=pdf1)
        self.assertEqual((s, out["rev"]), (200, 1))
        s, out, _ = bob.req("PUT", path, raw=pdf1)
        self.assertTrue(out["unchanged"])
        s, out, _ = bob.req("PUT", path, raw=pdf2)
        self.assertEqual((out["rev"], out["prev_rev"], out["revised"]), (2, 1, True))
        s, lst, _ = bob.req("GET", f"/api/projects/{pid}/pdfs")
        self.assertEqual([(x["name"], x["rev"]) for x in lst["pdfs"]], [(name, 2)])
        s, body, r = bob.req("GET", path)
        self.assertEqual((s, body), (200, pdf2))
        etag = r.getheader("ETag")
        s, _, _ = bob.req("GET", path, headers={"If-None-Match": etag})
        self.assertEqual(s, 304)
        s, revs, _ = bob.req("GET", path + "/revs")
        self.assertEqual([x["rev"] for x in revs["revs"]], [1])
        s, body, _ = bob.req("GET", path + "/revs/1")
        self.assertEqual(body, pdf1)
        blob = server.Handler.app.blob_path(hashlib.sha256(pdf1).hexdigest())
        self.assertTrue(blob.exists())
        self.assertEqual(bob.req("DELETE", path)[0], 200)
        self.assertFalse(blob.exists())   # no longer referenced → removed

        # company library
        self.assertEqual(bob.req("PUT", "/api/library/templates", {"value": [{"finish_tag": "W1"}]})[0], 200)
        s, out, _ = admin.req("GET", "/api/library/templates")
        self.assertEqual(out["value"], [{"finish_tag": "W1"}])
        self.assertEqual(admin.req("PUT", "/api/library/../etc", {"value": 1})[0], 404)

        # delete rights: another user's project needs creator or admin
        s, p2, _ = admin.req("POST", "/api/projects", {"name": "Admin job"})
        self.assertEqual(bob.req("DELETE", f"/api/projects/{p2['id']}")[0], 403)
        self.assertEqual(bob.req("DELETE", f"/api/projects/{pid}")[0], 200)
        self.assertEqual(bob.req("GET", f"/api/projects/{pid}/annotations")[0], 404)

        # admin turns Bob off → his session stops working
        s, users, _ = admin.req("GET", "/api/users")
        bob_id = [u["id"] for u in users["users"] if u["email"] == "bob@v.ca"][0]
        self.assertEqual(admin.req("PATCH", f"/api/users/{bob_id}", {"active": False})[0], 200)
        self.assertEqual(bob.req("GET", "/api/projects")[0], 401)
        # the last admin can't be removed
        admin_id = [u["id"] for u in users["users"] if u["role"] == "admin"][0]
        self.assertEqual(admin.req("PATCH", f"/api/users/{admin_id}", {"role": "user"})[0], 400)

        # password change, logout
        self.assertEqual(admin.req("POST", "/api/account/password", {"current": "wrong", "new": "newpassword1"})[0], 400)
        self.assertEqual(admin.req("POST", "/api/account/password", {"current": "correct horse", "new": "newpassword1"})[0], 200)
        self.assertEqual(admin.req("POST", "/api/logout")[0], 200)
        self.assertEqual(admin.req("GET", "/api/me")[0], 401)

    def test_email_flows(self):
        sent = []
        real = server.send_mail
        server.send_mail = lambda cfg, to, subject, text, html=None: sent.append({"to": to, "subject": subject, "text": text, "cfg": cfg})
        try:
            admin = Client(self.port)
            admin.req("POST", "/api/setup", {"name": "Al Admin", "email": "mail-admin@v.ca", "password": "correct horse"})
            email = "mail-admin@v.ca"
            self.assertFalse(admin.req("GET", "/api/status")[1]["email_enabled"])
            # invite without email configured → link only
            s, out, _ = admin.req("POST", "/api/invites", {"email": "early@v.ca"})
            self.assertEqual((s, out["emailed"]), (200, False))
            # configure SMTP; password never comes back
            s, out, _ = admin.req("PUT", "/api/settings/email", {"smtp_host": "mail.v.ca", "smtp_port": "465", "smtp_user": "noreply@v.ca",
                                                                  "smtp_password": "secret", "smtp_from": "Vanguard <noreply@v.ca>", "public_url": "https://takeoff.v.ca/"})
            self.assertTrue(out["configured"])
            s, cfg, _ = admin.req("GET", "/api/settings/email")
            self.assertTrue(cfg["has_password"])
            self.assertNotIn("smtp_password", cfg)
            admin.req("PUT", "/api/settings/email", {"smtp_password": ""})   # blank keeps it
            self.assertTrue(admin.req("GET", "/api/settings/email")[1]["has_password"])
            self.assertEqual(admin.req("PUT", "/api/settings/email", {"smtp_port": "abc"})[0], 400)
            self.assertEqual(admin.req("POST", "/api/settings/email/test")[0], 200)
            self.assertEqual((sent[-1]["to"], sent[-1]["subject"]), (email, "Vanguard Takeoff test email"))
            self.assertTrue(admin.req("GET", "/api/status")[1]["email_enabled"])
            # invite is emailed with the public URL
            s, out, _ = admin.req("POST", "/api/invites", {"email": "carl@v.ca"})
            self.assertTrue(out["emailed"])
            self.assertEqual(sent[-1]["to"], "carl@v.ca")
            self.assertIn("https://takeoff.v.ca/invite?token=", sent[-1]["text"])
            token = sent[-1]["text"].split("invite?token=")[1].split()[0]
            carl = Client(self.port)
            self.assertEqual(carl.req("POST", f"/api/invites/{token}/accept", {"name": "Carl", "password": "carlpassword"})[0], 200)
            # forgot password: same answer for unknown emails, mail only for real ones
            n = len(sent)
            anon = Client(self.port)
            self.assertEqual(anon.req("POST", "/api/password/forgot", {"email": "nobody@v.ca"})[0], 200)
            self.assertEqual(anon.req("POST", "/api/password/forgot", {"email": "carl@v.ca"})[0], 200)
            import time as _t; _t.sleep(0.6)   # mail goes out just after the response
            self.assertEqual(len(sent), n + 1)
            self.assertEqual(sent[-1]["to"], "carl@v.ca")
            reset = sent[-1]["text"].split("reset?token=")[1].split()[0]
            self.assertEqual(anon.req("GET", f"/api/password/reset/{reset}")[1]["email"], "carl@v.ca")
            self.assertEqual(anon.req("POST", f"/api/password/reset/{reset}", {"password": "short"})[0], 400)
            s, out, _ = anon.req("POST", f"/api/password/reset/{reset}", {"password": "brand new pass"})
            self.assertEqual((s, out["user"]["email"]), (200, "carl@v.ca"))
            self.assertEqual(carl.req("GET", "/api/me")[0], 401)          # old session signed out
            self.assertEqual(anon.req("GET", "/api/me")[0], 200)           # new one works
            self.assertEqual(Client(self.port).req("POST", f"/api/password/reset/{reset}", {"password": "again again"})[0], 404)  # one-time
            # admin-triggered reset, and a mail failure is reported, not fatal
            users = admin.req("GET", "/api/users")[1]["users"]
            carl_id = [u["id"] for u in users if u["email"] == "carl@v.ca"][0]
            s, out, _ = admin.req("POST", f"/api/users/{carl_id}/reset")
            self.assertTrue(out["emailed"] and "/reset?token=" in out["url"])
            def boom(*a, **k): raise OSError("connection refused")
            server.send_mail = boom
            s, out, _ = admin.req("POST", "/api/invites", {"email": "dana@v.ca"})
            self.assertEqual((s, out["emailed"]), (200, False))
            self.assertIn("connection refused", out["email_error"])
            self.assertEqual(admin.req("POST", "/api/settings/email/test")[0], 400)
            # non-admins can't see or change mail settings
            self.assertEqual(anon.req("GET", "/api/settings/email")[0], 403)
        finally:
            server.send_mail = real

    def test_ai_runpod_serverless(self):
        # a stand-in for RunPod Serverless: jobs go in at /run and are polled at /status
        from http.server import BaseHTTPRequestHandler
        seen = {"polls": 0}
        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _send(self, obj, code=200):
                b = json.dumps(obj).encode()
                self.send_response(code); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])) or b"{}")
                if self.path == "/v2/ep1/run":
                    seen["job"] = body; seen["auth"] = self.headers.get("Authorization"); seen["polls"] = 0
                    return self._send({"id": "job-1", "status": "IN_QUEUE"})
                self._send({}, 404)
            def do_GET(self):
                if self.path == "/v2/ep1/status/job-1":
                    seen["polls"] += 1
                    if seen["polls"] < 2:                     # still cold-starting
                        return self._send({"id": "job-1", "status": "IN_PROGRESS"})
                    route = seen["job"]["input"]["openai_route"]
                    out = {"data": [{"id": "Qwen/Qwen3-VL-8B-Instruct"}]} if route == "/v1/models" else \
                          {"choices": [{"message": {"content": '[{"tag": "WP-1", "stud_size": "3-5/8\\"", "stud_oc": 16}]'}}]}
                    return self._send({"id": "job-1", "status": "COMPLETED", "output": [out]})
                self._send({}, 404)
        fake = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=fake.serve_forever, daemon=True).start()
        admin = Client(self.port)
        admin.req("POST", "/api/setup", {"name": "A", "email": "rp@v.ca", "password": "correct horse"})
        base = f"http://127.0.0.1:{fake.server_address[1]}/v2/ep1/openai/v1"
        self.assertEqual(admin.req("PUT", "/api/settings/ai", {"ai_base_url": base, "ai_api_key": "rp-key", "ai_model": "Qwen/Qwen3-VL-8B-Instruct"})[0], 200)
        s, out, _ = admin.req("POST", "/api/settings/ai/test")
        self.assertEqual((s, out["models"]), (200, ["Qwen/Qwen3-VL-8B-Instruct"]))
        self.assertEqual(seen["job"]["input"]["openai_route"], "/v1/models")
        self.assertEqual(seen["auth"], "Bearer rp-key")
        s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"text": "WALL SCHEDULE\nWP-1\n5/8 GYPSUM BOARD EACH SIDE", "source": "A2.0"})
        self.assertEqual((s, out["walls"][0]["tag"]), (200, "WP-1"))
        job = seen["job"]["input"]
        self.assertEqual(job["openai_route"], "/v1/chat/completions")
        self.assertEqual(job["openai_input"]["model"], "Qwen/Qwen3-VL-8B-Instruct")
        self.assertIn("5/8 GYPSUM BOARD", job["openai_input"]["messages"][0]["content"])
        self.assertGreaterEqual(seen["polls"], 2)

    def test_ai_flow(self):
        # a stand-in for vLLM's OpenAI-compatible server
        import base64
        from http.server import BaseHTTPRequestHandler
        seen = {}
        class Fake(BaseHTTPRequestHandler):
            def log_message(self, *a): pass
            def _send(self, obj):
                b = json.dumps(obj).encode()
                self.send_response(200); self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
            def do_GET(self):
                seen["auth"] = self.headers.get("Authorization")
                self._send({"data": [{"id": "Qwen/Qwen3.5-9B", "max_model_len": 8128}]})
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                seen["body"] = body
                if seen.get("reject_effort") and "reasoning_effort" in body:
                    b = b'{"error": "unknown field: reasoning_effort"}'
                    self.send_response(400); self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
                    return
                reply = seen.get("reply", '```json\n[{"tag": "1A", "stud_size": "3-5/8\\"", "stud_gauge": "20ga", "stud_oc": 16, "layers_per_side": 1, "sides": 2, "height": "to deck"}]\n```')
                seen.setdefault("bodies", []).append(body)
                if seen.get("think_runs_out") and (body.get("chat_template_kwargs") or {}).get("enable_thinking"):
                    return self._send({"choices": [{"message": {"content": "<think>Let me look at every wall type in tur"}, "finish_reason": "length"}]})
                self._send({"choices": [{"message": {"content": reply}}]})
        fake = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=fake.serve_forever, daemon=True).start()
        try:
            admin = Client(self.port)
            admin.req("POST", "/api/setup", {"name": "A", "email": "ai@v.ca", "password": "correct horse"})
            img = "data:image/png;base64," + base64.b64encode(b"\x89PNG fake image").decode()
            # not configured yet → clear message
            s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"image": img})
            self.assertEqual(s, 400)
            self.assertFalse(admin.req("GET", "/api/status")[1]["ai_enabled"])
            self.assertEqual(admin.req("PUT", "/api/settings/ai", {"ai_base_url": "ftp://x"})[0], 400)
            base = f"http://127.0.0.1:{fake.server_address[1]}/v1"
            self.assertEqual(admin.req("PUT", "/api/settings/ai", {"ai_base_url": base, "ai_api_key": "k-secret"})[0], 200)
            s, cfg, _ = admin.req("GET", "/api/settings/ai")
            self.assertTrue(cfg["has_key"] and "ai_api_key" not in cfg)
            s, out, _ = admin.req("POST", "/api/settings/ai/test")
            self.assertEqual((s, out["models"]), (200, ["Qwen/Qwen3.5-9B"]))
            self.assertEqual(seen["auth"], "Bearer k-secret")   # key stays server-side
            self.assertTrue(admin.req("GET", "/api/status")[1]["ai_enabled"])
            # keep-warm: one ping at a time, then "ready" (a Pod checks /models)
            s, out, _ = admin.req("POST", "/api/ai/warm")
            self.assertEqual(s, 200)
            for _ in range(50):
                if admin.req("GET", "/api/ai/warm")[1]["state"] == "ready": break
                time.sleep(0.05)
            self.assertEqual(admin.req("GET", "/api/ai/warm")[1]["state"], "ready")
            self.assertEqual(admin.req("POST", "/api/ai/warm")[1]["state"], "ready")   # fresh: no new ping
            # read a schedule: fenced JSON is parsed, image + answer logged
            s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"image": img, "hint": "all walls to deck"})
            self.assertEqual((s, out["walls"][0]["tag"], out["model"]), (200, "1A", "Qwen/Qwen3.5-9B"))
            sent = seen["body"]["messages"][0]["content"]
            self.assertEqual(sent[0]["image_url"]["url"], img)
            self.assertIn("all walls to deck", sent[1]["text"])
            self.assertTrue(server.Handler.app.blob_path(hashlib.sha256(b"\x89PNG fake image").hexdigest()).exists())
            # one highlighted schedule entry → one assembly; conditional items become variables
            seen["reply"] = json.dumps({"tag": "W2", "stud_size": "92mm", "stud_gauge": "25ga", "stud_oc": 16, "board": "5/8\" Type X", "sides": 2,
                                        "variables": [{"label": "Washroom board", "where": "in washrooms", "kind": "swap", "replaces": "5/8\" Type X", "with": "5/8\" Type X MR"}, {"nothing": 1}]})
            s, out, _ = admin.req("POST", "/api/ai/build-assembly", {"entry_text": "W2 92mm stud ...", "items": [{"text": "1 layer 5/8 Type X each side"}, {"text": "MR board in washrooms", "conditional": True}]})
            self.assertEqual((s, out["wall"]["tag"], len(out["wall"]["variables"])), (200, "W2", 1))
            self.assertIn("CONDITIONAL (list each under variables, not in the base assembly):\n1. MR board in washrooms", seen["body"]["messages"][0]["content"])
            # specifications: product requirements from spec text, our scope included
            seen["reply"] = '{"items": [{"category": "gypsum_board", "manufacturers": ["CGC"], "basis_of_design": "CGC Sheetrock Firecode X", "substitutions": false, "section": "09 29 00"}, "junk"]}'
            s, out, _ = admin.req("POST", "/api/ai/read-specs", {"pages": [{"label": "SPEC p.12", "text": "SECTION 09 29 00 ... Basis-of-Design: CGC Sheetrock Firecode X"}]})
            self.assertEqual((s, len(out["items"]), out["items"][0]["basis_of_design"]), (200, 1, "CGC Sheetrock Firecode X"))
            self.assertIn("OUR COMPANY'S SCOPE OF WORK", seen["body"]["messages"][0]["content"])
            self.assertIn("=== PAGE: SPEC p.12 ===", seen["body"]["messages"][0]["content"])
            self.assertEqual(admin.req("POST", "/api/ai/read-specs", {"pages": []})[0], 400)
            # find the types on a sheet: boxes in 0–1000 come back as 0–1, bad ones dropped
            seen["reply"] = '{"types": [{"tag": "C", "kind": "wall", "title": "PARTITION TYPE -C-", "box": [650, 20, 1000, 250]}, {"tag": "x", "box": [5, 5, 6, 6]}, {"tag": "y"}], "notes_box": [420, 760, 640, 990]}'
            s, out, _ = admin.req("POST", "/api/ai/find-types", {"image": img})
            self.assertEqual(s, 200)
            self.assertEqual([t["tag"] for t in out["types"]], ["C"])
            self.assertEqual(out["types"][0]["box"], [0.65, 0.02, 1.0, 0.25])
            self.assertEqual(out["notes_box"], [0.42, 0.76, 0.64, 0.99])
            self.assertNotIn("said", out)
            seen["reply"] = "I can see a partition detail but"
            s, out, _ = admin.req("POST", "/api/ai/find-types", {"image": img})
            self.assertEqual((out["types"], out["said"]), ([], "I can see a partition detail but"))
            self.assertEqual(admin.req("POST", "/api/ai/find-types", {"image": "nope"})[0], 400)
            self.assertEqual(admin.req("POST", "/api/ai/build-assembly", {"items": []})[0], 400)
            seen.pop("reply")
            # the project chat: reply + validated proposals (unknown types and empty updates dropped)
            seen["reply"] = json.dumps({"reply": "Here's W9.", "actions": [
                {"type": "create_assembly", "tag": "W9", "measure": "wall", "base": "W1", "height_ft": 12, "board_layers": 2, "evil": 1},
                {"type": "update_assembly", "tag": "W2", "set": {"nope": 1}}, {"type": "format_disk", "tag": "x"},
                {"type": "add_variable", "tag": "W2", "label": "MR", "kind": "swap", "replaces": "Type X", "with": "Type X MR", "share_pct": 25}]})
            s, out, _ = admin.req("POST", "/api/ai/chat", {"messages": [{"role": "user", "content": "make a 2-layer W9 at 12'"}], "context": {"assemblies": [{"tag": "W2"}]}})
            self.assertEqual((s, out["reply"], [a["type"] for a in out["actions"]]), (200, "Here's W9.", ["create_assembly", "add_variable"]))
            self.assertNotIn("evil", out["actions"][0])
            self.assertEqual(seen["body"]["messages"][0]["role"], "system")
            self.assertEqual(admin.req("POST", "/api/ai/chat", {"messages": []})[0], 400)
            seen.pop("reply")
            # corrections recorded against the result
            self.assertEqual(admin.req("POST", "/api/ai/feedback", {"log_id": out["log_id"], "final": [{"tag": "1A", "stud_gauge": "25ga"}]})[0], 200)
            # a bad answer is reported and still logged
            seen["reply"] = "Sorry, I can't read that."
            s, bad, _ = admin.req("POST", "/api/ai/read-schedule", {"image": img})
            self.assertEqual((s, bad["walls"]), (200, []))
            self.assertIn("not with a list", bad["error"])
            s, log, _ = admin.req("GET", "/api/ai/log")
            self.assertEqual((log["total"], log["reviewed"]), (7, 1))  # (before the text read below; incl. build-assembly, read-specs, two find-types and chat)
            # thinking is on unless turned off: asked with thinking and room for it
            self.assertTrue(admin.req("GET", "/api/settings/ai")[1]["ai_thinking"])
            s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"text": "INTERIOR PARTITION\nP1", "source": "A002 p3"})
            self.assertEqual(seen["body"]["chat_template_kwargs"], {"enable_thinking": True})
            self.assertNotIn("reasoning_effort", seen["body"])
            self.assertGreater(seen["body"]["max_tokens"], 10000)
            # the thinking runs out of room (nothing left of the answer) → asked again straight
            seen["think_runs_out"] = True; seen["bodies"] = []
            seen["reply"] = '[{"tag": "P1", "stud_size": "92mm", "stud_oc": 16}]'
            s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"text": "INTERIOR PARTITION\nP1", "source": "A002 p3"})
            self.assertEqual((s, out["walls"][0]["tag"]), (200, "P1"))
            self.assertEqual([b["chat_template_kwargs"]["enable_thinking"] for b in seen["bodies"]], [True, False])
            seen.pop("think_runs_out")
            self.assertEqual(admin.req("PUT", "/api/settings/ai", {"ai_thinking": False})[0], 200)
            self.assertFalse(admin.req("GET", "/api/settings/ai")[1]["ai_thinking"])
            # the schedule as text (found in the project's drawings): sent as plain text
            seen["reply"] = '[{"tag": "P1", "stud_size": "92mm", "stud_oc": 16}]'
            s, out, _ = admin.req("POST", "/api/ai/read-schedule", {"text": "INTERIOR PARTITION\nP1\n· 16mm GYPSUM WALL BOARD", "source": "A002 p3"})
            self.assertEqual((s, out["walls"][0]["tag"]), (200, "P1"))
            sent = seen["body"]["messages"][0]["content"]
            self.assertIsInstance(sent, str)
            self.assertEqual(seen["body"]["chat_template_kwargs"], {"enable_thinking": False})
            self.assertEqual(seen["body"]["reasoning_effort"], "none")   # Ollama's way of turning thinking off
            self.assertLess(seen["body"]["max_tokens"], 8128)          # sized to fit the served context window
            self.assertGreater(seen["body"]["max_tokens"], 4000)
            self.assertIn("16mm GYPSUM WALL BOARD", sent)
            # a server that refuses reasoning_effort gets the request again without it
            seen["reject_effort"] = True
            s, out2, _ = admin.req("POST", "/api/ai/read-schedule", {"text": "INTERIOR PARTITION\nP1", "source": "A002 p3"})
            self.assertEqual((s, out2["walls"][0]["tag"]), (200, "P1"))
            self.assertNotIn("reasoning_effort", seen["body"])
            seen.pop("reject_effort")
            # plain English → a formula the builder can evaluate
            seen["reply"] = '{"formula": "ceil(SF / 16) * (PLENUM + 1) / 12", "explanation": "a rod every 4x4, deck to ceiling plus 1 foot, 12 foot lengths"}'
            s, out, _ = admin.req("POST", "/api/ai/formula", {"text": "suspended rod every 4x4, U/S of deck to ceiling plus 1'", "material": "Pencil rod 1/4\" (12' pc)", "unit": "pc",
                                                              "values": {"SF": 1000, "PLENUM": 5, "bogus": 3}})
            self.assertEqual((s, out["formula"]), (200, "ceil(SF / 16) * (PLENUM + 1) / 12"))
            fsent = seen["body"]["messages"][0]["content"]
            self.assertIn("suspended rod every 4x4", fsent)
            self.assertIn("SF=1000", fsent)
            self.assertNotIn("bogus", fsent)
            for bad in ('{"formula": "SF * fetch(1)"}', '{"formula": "SF * (2"}', 'no json here'):
                seen["reply"] = bad
                s, out, _ = admin.req("POST", "/api/ai/formula", {"text": "every 2 feet"})
                self.assertEqual((s, out["formula"]), (200, ""))
                self.assertIn("couldn't be used", out["error"])
            self.assertEqual(admin.req("POST", "/api/ai/formula", {"text": ""})[0], 400)
            self.assertIn("from A002 p3", sent)
            # scope notes → JSON object (fenced, with chatter) normalised
            seen["reply"] = 'Here you go:\n```json\n{"existing_walls_in_scope": "no", "reason": "Existing walls to remain, no work.", "notes": [{"mark": "4", "text": "Fur out existing wall", "action": "fur_existing", "rooms": ["EXAM 7"], "wall_type": "F1"}], "wall_types": [{"tag": "wp-1", "typical": true, "condition": "none", "stud_in": 3.625, "board_in": 0.5, "layers_per_side": 1, "sides": 2}, {"tag": "WP-2", "typical": false, "condition": "pocket_door", "condition_text": "AT POCKET DOOR LOCATIONS", "stud_in": 6, "board_in": 0.5}], "legend": [{"label": "EXISTING WALL TO REMAIN", "meaning": "existing_wall"}, {"label": "DOOR TAG", "meaning": "door_tag", "prefix": "D"}]}\n```'
            s, out, _ = admin.req("POST", "/api/ai/read-notes", {"text": "KEYNOTES\n4. FUR OUT EXISTING WALL W/ 1-5/8\" STUDS", "source": "A101"})
            self.assertEqual(s, 200)
            self.assertEqual(out["result"]["existing_walls_in_scope"], "no")
            self.assertEqual(out["result"]["notes"][0]["mark"], "4")
            self.assertEqual(out["result"]["notes"][0]["rooms"], ["EXAM 7"])
            self.assertEqual([e["meaning"] for e in out["result"]["legend"]], ["existing_wall", "door_tag"])
            self.assertEqual(out["result"]["legend"][1]["prefix"], "D")
            wt = out["result"]["wall_types"]
            self.assertEqual([(t["tag"], t["typical"], t["overall_in"]) for t in wt], [("WP-1", True, 4.625), ("WP-2", False, 7.0)])
            self.assertEqual(admin.req("POST", "/api/ai/read-notes", {"text": "x"})[0], 400)
            # vision review of run tiles
            seen["reply"] = '[{"n": 1, "wall": false, "status": "unknown", "confidence": 0.9, "why": "counter"}, {"n": 2, "wall": true, "status": "existing", "tag": "WP-2", "confidence": 0.7}, {"n": 9, "wall": true}]'
            s, out, _ = admin.req("POST", "/api/ai/review-runs", {"image": img, "count": 2, "legend": "existing walls screened"})
            self.assertEqual(s, 200)
            self.assertEqual([(v["n"], v["wall"], v["status"]) for v in out["verdicts"]], [(1, False, "unknown"), (2, True, "existing")])
            sent = seen["body"]["messages"][0]["content"]
            self.assertEqual(sent[0]["image_url"]["url"], img)
            self.assertIn("existing walls screened", sent[1]["text"])
            # wrong image type refused
            self.assertEqual(admin.req("POST", "/api/ai/read-schedule", {"image": "data:text/plain;base64,aGk="})[0], 400)
        finally:
            fake.shutdown(); fake.server_close()

    def test_wall_model(self):
        import random as _r
        admin = Client(self.port)
        admin.req("POST", "/api/setup", {"name": "A", "email": "wm@v.ca", "password": "correct horse"})
        s, st, _ = admin.req("GET", "/api/ai/walls/model")
        self.assertEqual((s, st["model"], st["decisions"]), (200, None, 0))
        # too little to learn from → a clear refusal
        self.assertEqual(admin.req("POST", "/api/ai/walls/train")[0], 400)
        # reviews from 6 sheets: thin, unhatched, untagged runs are dropped; tagged hatched ones kept
        rng = _r.Random(3)
        for sh in range(6):
            rows = []
            for _ in range(60):
                y = rng.random() < 0.7
                f = [rng.uniform(4, 8) if y else rng.uniform(2, 3), rng.uniform(1, 3), 0, 1, 1, 0.5, rng.uniform(2, 9) if y else 0,
                     1 if y else 0, 0, 0, 0, 0 if y else 1, 2 if y else 0, 0 if y else 2, 0, rng.random(), rng.random(), 0, 0, 0.3]
                rows.append({"f": f, "y": int(y), "tag": "P1" if y else None})
            rows.append({"f": ["bad"], "y": 1})          # junk rows are skipped
            s, out, _ = admin.req("POST", "/api/ai/walls/decisions", {"sheet": f"A20{sh}", "project": "p1", "feature_version": 1, "rows": rows})
            self.assertEqual((s, out["saved"]), (200, 60))
        import time as _t
        for _ in range(100):                               # 360 reviews ≥ 300 → trains on its own
            st = admin.req("GET", "/api/ai/walls/model")[1]
            if st["model"] and not st["training"]:
                break
            _t.sleep(0.1)
        self.assertIsNotNone(st["model"])
        self.assertEqual(st["model"]["format"], "gbdt-v1")
        self.assertGreater(st["model"]["metrics"]["accuracy"], 0.9)
        # manual retrain (admin) learns from everything so far
        s, out, _ = admin.req("POST", "/api/ai/walls/train")
        self.assertEqual(s, 200)
        self.assertIn("auc", out["metrics"])
        self.assertEqual(admin.req("GET", "/api/ai/walls/model")[1]["since_train"], 0)
        self.assertEqual(admin.req("POST", "/api/ai/walls/decisions", {"rows": [{}] * 5001})[0], 400)

    def test_lockout(self):
        c = Client(self.port)
        for _ in range(5):
            c.req("POST", "/api/login", {"email": "nobody@v.ca", "password": "x"})
        self.assertEqual(c.req("POST", "/api/login", {"email": "nobody@v.ca", "password": "x"})[0], 429)

    def test_static(self):
        c = Client(self.port)
        s, body, r = c.req("GET", "/projects/some/route")
        self.assertEqual(s, 200)
        self.assertIn(b"<title>app</title>", body)
        s, body, r = c.req("GET", "/assets/app.js")
        self.assertEqual((s, r.getheader("Content-Type")), (200, "application/javascript"))
        self.assertEqual(c.req("GET", "/assets/missing.js")[0], 404)
        self.assertEqual(c.req("GET", "/../../etc/passwd")[0] in (200, 404), True)


if __name__ == "__main__":
    unittest.main()


class SseTest(unittest.TestCase):
    def test_streamed_chat_is_put_back_together(self):
        import server
        lines = [b'data: {"model":"qwen3-vl:8b-instruct","choices":[{"delta":{"role":"assistant","content":"[{\\"a\\""}}]}\n', b"\n",
                 b'data: {"choices":[{"delta":{"content":": 1}]"},"finish_reason":"stop"}]}\n', b"data: [DONE]\n"]
        out = server.read_sse_chat(iter(lines))
        self.assertEqual(out["choices"][0]["message"]["content"], '[{"a": 1}]')
        self.assertEqual(out["choices"][0]["finish_reason"], "stop")
        self.assertEqual(out["model"], "qwen3-vl:8b-instruct")


class FbmDailyTest(unittest.TestCase):
    def test_prices_go_to_linked_materials_and_assemblies(self):
        with tempfile.TemporaryDirectory() as d:
            app = server.App(Path(d), None)
            lib = [{"id": "a", "name": "Stud", "fbm_sku": "112233", "unit_cost": 9.5},
                   {"id": "b", "name": "Board", "sku": "445566", "unit_cost": 18},
                   {"id": "c", "name": "Mud", "unit_cost": 22}]
            tpl = [{"id": "t1", "materials": [{"lib_id": "a", "unit_cost": 9.5}, {"lib_id": "b", "unit_cost": 36, "cost_factor": 2},
                                              {"lib_id": "a", "unit_cost": 7, "price_manual": True}]}]
            c = app.db()
            c.execute("INSERT INTO library VALUES ('materials',?,0)", (json.dumps(lib),))
            c.execute("INSERT INTO library VALUES ('templates',?,0)", (json.dumps(tpl),))
            c.commit(); c.close()
            job = {"state": "done", "items": [{"sku": "112233", "unit_cost": 9.95}, {"sku": "445566", "unit_cost": 18},
                                              {"sku": "999", "unit_cost": 1}]}
            rep = server.fbm_auto_apply(app, job)
            self.assertEqual([u["name"] for u in rep["updated"]], ["Stud"])
            self.assertEqual((rep["unchanged"], rep["review"]), (1, 1))
            c = app.db()
            lib2 = json.loads(c.execute("SELECT json FROM library WHERE kind='materials'").fetchone()["json"])
            tpl2 = json.loads(c.execute("SELECT json FROM library WHERE kind='templates'").fetchone()["json"])
            c.close()
            self.assertEqual(lib2[0]["unit_cost"], 9.95)
            self.assertEqual(lib2[0]["price_history"][0]["source"], "myFBM (daily)")
            self.assertEqual(lib2[1]["fbm_sku"], "445566")          # linked by its SKU from now on
            self.assertEqual(tpl2[0]["materials"][0]["unit_cost"], 9.95)
            self.assertEqual(tpl2[0]["materials"][1]["unit_cost"], 36)   # 18 × 2, unchanged
            self.assertEqual(tpl2[0]["materials"][2]["unit_cost"], 7)    # typed by hand stays

    def test_a_failed_run_reports(self):
        rep = server.fbm_auto_apply(None, {"state": "error", "error": "No sign-in code was entered within 5 minutes."})
        self.assertIn("sign-in code", rep["error"])


class MigrationTest(unittest.TestCase):
    def test_library_cleared_once_with_backup_and_industry_stamped(self):
        with tempfile.TemporaryDirectory() as d:
            app = server.App(Path(d), None)
            c = app.db()
            # pretend an old server: library filled, migration not run yet
            c.execute("DELETE FROM settings WHERE key='migr_clear_templates'")
            c.execute("INSERT INTO library VALUES ('templates', ?, 0)", (json.dumps([{"id": "t1", "name": "W1"}]),))
            c.commit(); c.close()
            app2 = server.App(Path(d), None)
            c = app2.db()
            self.assertEqual(c.execute("SELECT json FROM library WHERE kind='templates'").fetchone()["json"], "[]")
            self.assertTrue(list((Path(d) / "backups").glob("assemblies-before-clear-*.json")))
            # a second start leaves new assemblies alone
            c.execute("UPDATE library SET json=? WHERE kind='templates'", (json.dumps([{"id": "t2"}]),)); c.commit(); c.close()
            server.App(Path(d), None)
            c = app2.db()
            self.assertIn("t2", c.execute("SELECT json FROM library WHERE kind='templates'").fetchone()["json"])
            server.REQ_CTX.industry = "commercial"
            c.execute("INSERT INTO ai_log (kind, created_at) VALUES ('x', 0)"); c.commit()
            server.REQ_CTX.industry = ""
            self.assertEqual(c.execute("SELECT industry FROM ai_log").fetchone()["industry"], "commercial")
            c.close()


def _test_training_sheet_saved_and_counted(self):
    import gzip
    admin = Client(self.port)
    admin.req("POST", "/api/setup", {"name": "A", "email": "tr@v.ca", "password": "correct horse"})
    s, pr, _ = admin.req("POST", "/api/projects", {"name": "Terralux", "industry": "multi_family"})
    self.assertEqual(s, 200)
    s, _, _ = admin.req("POST", f"/api/projects/{pr['id']}/training/sheet",
                        {"key": "a.pdf#3", "w": 100, "h": 80, "upp": 0.1, "segs": "AAAA", "shapes": [{"measure_role": "wall", "verts_norm": [[0, 0], [1, 1]]}]})
    self.assertEqual(s, 200)
    self.assertEqual(admin.req("POST", f"/api/projects/{pr['id']}/training/sheet", {"key": "x"})[0], 400)
    s, summ, _ = admin.req("GET", "/api/training/summary")
    self.assertEqual((summ["projects"], summ["sheets"], summ["by_industry"]), (1, 1, {"multi_family": 1}))
    f = next((Path(self.tmp.name) / "data" / "training" / pr["id"]).glob("*.json.gz"))
    with gzip.open(f, "rt") as fh:
        rec = json.load(fh)
    self.assertEqual((rec["industry"], rec["project"]), ("multi_family", "Terralux"))


ServerTest.test_training_sheet_saved_and_counted = _test_training_sheet_saved_and_counted


class ScopeTest(unittest.TestCase):
    def test_default_and_custom_scope(self):
        b = server.scope_block({})
        self.assertIn("Fire stopping", b)
        self.assertIn("Non-load-bearing steel stud framing", b)
        self.assertIn("never build them into an assembly", b)
        ours = b.split("USUALLY NOT OURS")[0]
        self.assertIn("box beams", ours)
        self.assertIn("Exterior heavy-gauge steel stud", ours)
        self.assertIn("Only interior partitions", server.scope_block({"ai_scope": "Only interior partitions"}))
        self.assertNotIn("Fire stopping", server.scope_block({"ai_scope": "Only interior partitions"}))


class BuildingConnectedTest(unittest.TestCase):
    """The bid board import with a stand-in for the browser reader."""
    setUp = ServerTest.setUp
    tearDown = ServerTest.tearDown

    def test_new_invites_become_projects(self):
        import io
        import time
        import zipfile
        board = {"invites": []}
        downloads = Path(self.tmp.name) / "bc"

        def pdf(n):
            return b"%PDF-1.4 " + str(n).encode() * 50

        def fake_run(cfg, mode, ids=None, out=None):
            self.assertEqual((cfg["bc_username"], cfg["bc_password"]), ("est@v.ca", "pw"))
            if mode == "list":
                yield {"step": "Reading the bid board"}
                yield {"done": True, "invites": board["invites"]}
                return
            for i in ids:
                d = downloads / i
                (d / "Drawings").mkdir(parents=True, exist_ok=True)
                (d / "Drawings" / "A101.pdf").write_bytes(pdf(1))
                buf = io.BytesIO()
                with zipfile.ZipFile(buf, "w") as z:
                    z.writestr("Tender/Arch/A-201.pdf", pdf(2))
                    z.writestr("Tender/Specs/09 21 16.pdf", pdf(3))
                    z.writestr("Tender/readme.txt", "x")
                    z.writestr("../../evil.pdf", pdf(4))
                (d / "Tender Package.zip").write_bytes(buf.getvalue())
                yield {"invite": {"id": i, "name": f"Job {i[-2:]}", "client": "Acme GC", "dir": str(d),
                                  "files": [{"path": "Drawings/A101.pdf"}, {"path": "Tender Package.zip"}, {"path": "../../etc/passwd"}],
                                  "skipped": [{"name": "Bid form.xlsx", "why": "not a PDF or zip"}]}}
            yield {"done": True}

        old_run, old_ready = server.bc_run, server.fbm_ready
        server.bc_run, server.fbm_ready = fake_run, (lambda: "")
        try:
            admin = Client(self.port)
            admin.req("POST", "/api/setup", {"name": "A", "email": "bc@v.ca", "password": "correct horse"})
            self.assertEqual(admin.req("POST", "/api/bc/sync")[0], 400)          # no sign-in saved yet
            self.assertEqual(admin.req("PUT", "/api/settings/bc", {"bc_username": "est@v.ca", "bc_password": "pw", "bc_auto": True, "bc_every": 5})[0], 200)
            s, cfg, _ = admin.req("GET", "/api/settings/bc")
            self.assertEqual((cfg["has_password"], cfg["bc_auto"], cfg["bc_every"]), (True, True, 15))
            self.assertNotIn("bc_password", cfg)

            def sync():
                admin.req("POST", "/api/bc/sync")
                for _ in range(100):
                    job = admin.req("GET", "/api/bc/sync")[1]
                    if job["state"] in ("done", "error"):
                        return job
                    time.sleep(0.05)
                self.fail("the sync never finished")
            a, b, c = "a" * 24, "b" * 24, "c" * 24
            # first check: what's already on the board is the baseline — nothing imported
            board["invites"] = [{"id": a, "name": "Old job", "trade": "Drywall"}, {"id": b, "name": "Older job", "trade": "Drywall"}]
            job = sync()
            self.assertEqual((job["state"], job["imported"]), ("done", []))
            states = {i["id"]: i["state"] for i in admin.req("GET", "/api/bc/invites")[1]["invites"]}
            self.assertEqual(states, {a: "baseline", b: "baseline"})
            self.assertEqual(admin.req("GET", "/api/projects")[1]["projects"], [])
            # a new invite arrives → downloaded, project made with every PDF (zips unpacked)
            board["invites"].append({"id": c, "name": "New job", "trade": "Drywall & Framing", "client": "Acme GC", "due": "2026-12-20T19:00:00Z"})
            job = sync()
            self.assertEqual((job["state"], job["new"], len(job["imported"])), ("done", 1, 1))
            pid = job["imported"][0]["project_id"]
            names = sorted(x["name"] for x in admin.req("GET", f"/api/projects/{pid}/pdfs")[1]["pdfs"])
            self.assertEqual(names, ["Drawings - A101.pdf", "Tender - Arch - A-201.pdf", "Tender - Specs - 09 21 16.pdf", "evil.pdf"])
            s, raw, _ = admin.req("GET", f"/api/projects/{pid}/pdfs/Drawings%20-%20A101.pdf")
            self.assertEqual(raw, pdf(1))
            proj = next(x for x in admin.req("GET", "/api/projects")[1]["projects"] if x["id"] == pid)
            self.assertEqual((proj["name"], proj["bc"]["client"], proj["bc"]["due"], proj["prep"]["state"]), ("Job cc (Acme GC)", "Acme GC", "2026-12-20T19:00:00Z", "queued"))
            inv = {i["id"]: i for i in admin.req("GET", "/api/bc/invites")[1]["invites"]}
            self.assertEqual((inv[c]["state"], inv[c]["project_id"]), ("imported", pid))
            self.assertIn("1 other file left out", inv[c]["note"])
            self.assertFalse((downloads / c).exists())                       # downloads cleaned up
            # the same board again: nothing new
            self.assertEqual(sync()["imported"], [])
            # an older invite imported on request
            s, job, _ = admin.req("POST", f"/api/bc/invites/{a}/import")
            self.assertEqual(s, 200)
            for _ in range(100):
                job = admin.req("GET", "/api/bc/sync")[1]
                if job["state"] == "done":
                    break
                time.sleep(0.05)
            self.assertEqual(len(job["imported"]), 1)
            self.assertEqual(admin.req("POST", f"/api/bc/invites/{'f' * 24}/import")[0], 404)
            # codes only when one is asked for
            self.assertEqual(admin.req("POST", "/api/bc/code", {"code": "123456"})[0], 400)
        finally:
            server.bc_run, server.fbm_ready = old_run, old_ready
