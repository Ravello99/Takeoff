"""Runs scripts/bc_sync.mjs for real (headless Chrome) against a stand-in
BuildingConnected: sign-in in steps (email → password → emailed code), the
bid board's data endpoints, folders, and downloads that redirect.

    python3 scripts/test_bc_sync.py /path/to/node_modules /path/to/chrome

Skipped (exit 0) when Playwright or Chrome isn't there.
"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse, parse_qs

HERE = Path(__file__).resolve().parent
OPP_A, OPP_B, FOLDER = "a" * 24, "b" * 24, "f" * 24
PDF = b"%PDF-1.4 drawing " + b"x" * 2000
seen = {"filters": []}


class BC(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def signed(self):
        return "s=ok" in (self.headers.get("Cookie") or "")

    def send(self, code, body=b"", ctype="text/html", headers=None):
        if isinstance(body, (dict, list)):
            body, ctype = json.dumps(body).encode(), "application/json"
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        u = urlparse(self.path)
        q = parse_qs(u.query)
        if u.path == "/opportunities/pipeline":
            if not self.signed():
                return self.send(302, headers={"Location": "/login"})
            return self.send(200, "<title>Bid Board</title><h1>Bid Board</h1>")
        if u.path == "/login":
            return self.send(200, """<title>Sign in</title>
<form id=f method=post action=/login>
  <label>Email <input type=email id=userName name=email></label>
  <div id=pw style="display:none"><label>Password <input type=password id=password name=password></label></div>
  <button type=button id=next onclick="document.getElementById('pw').style.display='block';this.style.display='none';document.getElementById('go').style.display='inline'">Next</button>
  <button type=submit id=go style="display:none">Sign in</button>
</form>""")
        if u.path == "/verify":
            return self.send(200, """<title>Verify</title><p>We sent a code to your email.</p>
<form method=post action=/verify><input autocomplete=one-time-code name=code><button type=submit>Verify</button></form>""")
        if u.path.startswith("/api/"):
            if not self.signed():
                return self.send(401, {"error": "unauthorized"})
            if u.path == "/api/opportunities/v2/counts":
                return self.send(200, {"UNDECIDED": 2})
            if u.path == "/api/opportunities/v2/pipeline":
                seen["filters"].append((q.get("userFilter", [""])[0], q.get("workflowStates[]", [""])[0]))
                if q.get("userFilter") == ["ALL"]:
                    return self.send(400, {"error": "bad filter"})
                if q.get("workflowStates[]") != ["UNDECIDED"]:
                    return self.send(200, {"results": [], "total": 0})
                rows = [{"_id": OPP_A, "name": "Clinic Fit-Up ", "tradeName": "Drywall", "client": {"company": {"name": "Acme GC"}},
                         "location": {"city": "Ottawa", "state": "Ontario"}, "dateDue": "2026-12-20T19:00:00.000Z", "workflowState": "UNDECIDED"},
                        {"_id": OPP_B, "name": "School Reno", "tradeName": "Drywall & Framing", "client": {"company": {"name": "Beta"}}, "location": {}}]
                return self.send(200, {"results": rows, "total": 2})
            if u.path == f"/api/opportunities/{OPP_A}":
                return self.send(200, {"_id": OPP_A, "name": "Clinic Fit-Up", "tradeName": "Drywall", "client": {"company": {"name": "Acme GC"}},
                                       "location": {"city": "Ottawa"}, "description": "Interior fit-up"})
            if u.path == f"/api/opportunities/{OPP_A}/files":
                return self.send(200, {"items": [
                    {"_id": "1" * 24, "type": "FILE", "name": "Arch Set.pdf", "size": len(PDF), "status": "ACTIVE", "downloadUrl": f"/_/download/file/{'1' * 24}/project"},
                    {"_id": "2" * 24, "type": "FILE", "name": "Bid Form.xlsx", "size": 10, "status": "ACTIVE", "downloadUrl": "/_/download/file/x/project"},
                    {"_id": FOLDER, "type": "FOLDER", "name": "Addendum #1", "status": "ACTIVE", "downloadUrl": "/_/download/folder"}]})
            if u.path == f"/api/opportunities/{OPP_A}/files/{FOLDER}":
                return self.send(200, {"items": [{"_id": "3" * 24, "type": "FILE", "name": "ADD-01 Sketches.pdf", "size": len(PDF), "status": "ACTIVE",
                                                  "downloadUrl": f"/_/download/file/{'3' * 24}/project"}]})
            return self.send(404, {"error": "no"})
        if u.path.startswith("/_/download/file/"):
            if not self.signed():
                return self.send(401, "no")
            return self.send(302, headers={"Location": "/blob/" + u.path.split("/")[4] + ".pdf"})
        if u.path.startswith("/blob/"):
            return self.send(200, PDF, "application/pdf")
        return self.send(404, "not here")

    def do_POST(self):
        u = urlparse(self.path)
        n = int(self.headers.get("Content-Length") or 0)
        form = parse_qs(self.rfile.read(n).decode())
        if u.path == "/login":
            if form.get("email") == ["est@vanguard.ca"] and form.get("password") == ["s3cret"]:
                return self.send(302, headers={"Location": "/verify"})
            return self.send(200, "<p>Incorrect email or password. Try again.</p><input type=password>")
        if u.path == "/verify":
            if form.get("code") == ["482913"]:
                return self.send(302, headers={"Location": "/opportunities/pipeline", "Set-Cookie": "s=ok; Path=/"})
            return self.send(200, "<p>Invalid code</p>")
        return self.send(404, "")


def run(home, env, code_after=None):
    errf = tempfile.TemporaryFile(mode="w+")   # Chrome's chatter must not fill a pipe nobody reads
    p = subprocess.Popen(["node", str(HERE / "bc_sync.mjs")], env={**os.environ, **env, "FBM_HOME": home},
                         stdout=subprocess.PIPE, stderr=errf, text=True)
    msgs = []
    for line in p.stdout:
        m = json.loads(line)
        if os.environ.get("BC_TEST_VERBOSE"):
            print(" ", line.strip()[:160], flush=True)
        msgs.append(m)
        if m.get("needs_code") and code_after:
            Path(home, "bc-code.txt").write_text(code_after)
    p.wait(timeout=120)
    errf.seek(0)
    return msgs, errf.read()


def main():
    nm = sys.argv[1] if len(sys.argv) > 1 else "/opt/npm-tools/node_modules"
    chrome = sys.argv[2] if len(sys.argv) > 2 else "/usr/bin/google-chrome"
    if not (Path(nm, "playwright").exists() and Path(chrome).exists()):
        print("skipped: Playwright or Chrome missing")
        return 0
    srv = ThreadingHTTPServer(("127.0.0.1", 0), BC)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    origin = f"http://127.0.0.1:{srv.server_address[1]}"
    with tempfile.TemporaryDirectory() as home:
        os.symlink(nm, Path(home, "node_modules"))
        Path(home, "package.json").write_text("{}")
        Path(home, "chrome-path").write_text(chrome)
        base = {"BC_ORIGIN": origin, "BC_USER": "est@vanguard.ca", "BC_PASS": "s3cret"}
        # wrong password → a clear message
        msgs, err = run(home, {**base, "BC_PASS": "nope"})
        assert "Incorrect email or password" in (msgs[-1].get("error") or ""), (msgs[-1], err[-500:])
        # sign in with the emailed code, then the bid board
        msgs, err = run(home, base, code_after="482913")
        assert any(m.get("needs_code") for m in msgs), msgs
        end = msgs[-1]
        assert end.get("done"), (end, err[-800:])
        inv = {i["id"]: i for i in end["invites"]}
        assert inv[OPP_A]["name"] == "Clinic Fit-Up" and inv[OPP_A]["client"] == "Acme GC" and inv[OPP_A]["due"].startswith("2026-12-20"), inv
        assert ("ALL", "UNDECIDED") in seen["filters"] and ("IM_FOLLOWING", "UNDECIDED") in seen["filters"]
        # the session is kept: no code the second time; downloads with folders
        out = Path(home, "dl")
        msgs, err = run(home, {**base, "BC_MODE": "download", "BC_IDS": f"{OPP_A},nothex", "BC_OUT": str(out)})
        assert not any(m.get("needs_code") for m in msgs), msgs
        got = [m["invite"] for m in msgs if m.get("invite")]
        assert len(got) == 1, (msgs, err[-800:])
        files = sorted(f["path"] for f in got[0]["files"])
        assert files == ["Addendum #1/ADD-01 Sketches.pdf", "Arch Set.pdf"], got[0]
        assert Path(out, OPP_A, "Arch Set.pdf").read_bytes() == PDF
        assert [s["name"] for s in got[0]["skipped"]] == ["Bid Form.xlsx"], got[0]["skipped"]
        assert msgs[-1].get("done")
    srv.shutdown()
    print("bc_sync: sign-in with code, bid board, session kept, downloads with folders — OK")
    return 0


if __name__ == "__main__":
    sys.exit(main())
