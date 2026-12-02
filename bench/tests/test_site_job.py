"""JOB=site and the ops stack's make-public-client: a fake public app and a fake gateway; synthetic data only."""
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
ROOT = os.path.join(HERE, "..")


class App(BaseHTTPRequestHandler):
    seen = 0

    def log_message(self, *a):
        pass

    def send(self, code, obj=None, html=False):
        data = b"<!doctype html>" if html else json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "text/html" if html else "application/json")
        self.send_header("content-length", str(len(data))); self.end_headers(); self.wfile.write(data)

    def do_GET(self):
        p = self.path.split("?")[0]
        if p in ("/", "/about", "/privacy", "/terms"):
            return self.send(200, html=True)
        if p == "/healthz":
            return self.send(200, {"status": "alive", "mode": "public"})
        if p == "/api/search":
            App.seen += 1
            return self.send(200, {"status": "ok", "results": [{"url": "https://docs.example/a", "engines": ["brave", "yacy"], "device": "desktop"}],
                                   "engines": {"searxng": "results", "yacy": "results"}, "cached": App.seen > 1})
        return self.send(404, {"status": "not_available_on_public_site"})


class Gateway(BaseHTTPRequestHandler):
    calls = []
    leak = False

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Gateway.calls.append((self.headers.get("authorization"), body))
        a = body.get("arguments", {})
        if body["tool"] in ("serp", "google_search", "research"):
            self.send_response(403); self.end_headers(); return
        refused = body["tool"] == "search" and a.get("sources") != "open"
        out = {"status": "ok" if (Gateway.leak or not refused) else "open_engines_only", "results": [] if refused else [{"url": "https://docs.example/a"}]}
        data = json.dumps(out).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
        self.wfile.write(data)


def serve(handler):
    s = HTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=s.serve_forever, daemon=True).start()
    return s


class SiteJobTest(unittest.TestCase):
    def setUp(self):
        self.app, self.gw = serve(App), serve(Gateway)
        App.seen, Gateway.calls, Gateway.leak = 0, [], False
        self.d = tempfile.mkdtemp()
        self.tok = os.path.join(self.d, "bench.token"); open(self.tok, "w").write("bench-token\n")
        self.vis = os.path.join(self.d, "app-public.token"); open(self.vis, "w").write("visitor-token\n")

    def tearDown(self):
        self.app.shutdown(); self.gw.shutdown()

    def run_job(self, **env):
        e = {**os.environ, "JOB": "site", "GATEWAY_URL": "http://127.0.0.1:%d" % self.gw.server_port, "TOKEN_FILE": self.tok, "OUT_DIR": self.d,
             "SITE_URL": "http://127.0.0.1:%d" % self.app.server_port, "VISITOR_TOKEN_FILE": self.vis, **env}
        return subprocess.run([sys.executable, os.path.join(HERE, "ops_jobs.py")], env=e, capture_output=True, text=True)

    def test_site_ok_uses_the_visitor_token_and_finds_every_route_refused(self):
        p = self.run_job()
        self.assertEqual(p.returncode, 0, p.stderr + p.stdout)
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "ok")
        self.assertEqual(out["pages"], {"/": 200, "/about": 200, "/privacy": 200, "/terms": 200})
        self.assertEqual((out["search"]["results"], out["search"]["repeat_cached"]), (1, True))
        self.assertEqual(out["search"]["tags_sample"], [{"engines": ["brave", "yacy"], "device": "desktop"}])
        self.assertTrue(all(c == 404 for c in out["blocked_routes"].values()))
        self.assertTrue(out["gateway_as_visitor"]["all_refused"])
        self.assertEqual(out["gateway_as_visitor"]["open_search"]["status"], "ok")
        self.assertEqual({a for a, _ in Gateway.calls}, {"Bearer visitor-token"}, "gateway checks use the visitor's token only")
        self.assertNotIn("visitor-token", p.stdout); self.assertNotIn("bench-token", p.stdout)

    def test_site_fails_when_the_gateway_lets_a_visitor_through(self):
        Gateway.leak = True
        p = self.run_job()
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed")
        self.assertFalse(out["gateway_as_visitor"]["all_refused"])

    def test_site_without_a_visitor_token_skips_the_gateway_part(self):
        p = self.run_job(VISITOR_TOKEN_FILE=os.path.join(self.d, "missing"))
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "ok"); self.assertTrue(out["gateway_as_visitor"].startswith("skipped"))


class MakePublicClientTest(unittest.TestCase):
    """The make-public-client command from deploy/komodo/serpvet-ops.stack.yaml, run on a temporary directory."""

    def script(self):
        import yaml
        stack = yaml.safe_load(open(os.path.join(ROOT, "deploy", "komodo", "serpvet-ops.stack.yaml")))
        svc = stack["services"]["make-public-client"]
        return svc["command"][2], svc["environment"]

    def run_it(self, root, create=True):
        code, envd = self.script()
        code = code.replace('"/secrets/clients.json"', repr(os.path.join(root, "secrets", "clients.json"))).replace('"/appsecrets/app-public.token"', repr(os.path.join(root, "app", "app-public.token")))
        code = code.replace("os.chown(tf, 1000, 1000)", "pass").replace("os.chown(b, st.st_uid, st.st_gid)", "pass").replace("os.chown(tmp, st.st_uid, st.st_gid)", "pass")
        e = {**os.environ, "CLIENT_ID": envd["CLIENT_ID"], "CLIENT_TOOLS": envd["CLIENT_TOOLS"], "PER_DAY": "5000", "PER_MINUTE": "60", "PUBLIC_CLIENT": "create" if create else ""}
        return subprocess.run([sys.executable, "-c", code], env=e, capture_output=True, text=True)

    def test_creates_once_then_changes_nothing(self):
        try:
            import yaml  # noqa: F401
        except ImportError:
            self.skipTest("pyyaml not installed")
        root = tempfile.mkdtemp(); os.makedirs(os.path.join(root, "secrets")); os.makedirs(os.path.join(root, "app"))
        cf = os.path.join(root, "secrets", "clients.json")
        json.dump([{"id": "serpvet-bench", "token_sha256": "0" * 64, "tools": ["search"]}], open(cf, "w"))
        self.assertIn("nothing to do", self.run_it(root, create=False).stdout)
        self.assertEqual(len(json.load(open(cf))), 1)
        p = self.run_it(root)
        self.assertEqual(p.returncode, 0, p.stderr)
        token = open(os.path.join(root, "app", "app-public.token")).read()
        self.assertNotIn(token, p.stdout)
        c = json.load(open(cf))[-1]
        self.assertEqual((c["id"], c["tools"], c["limits"]), ("public-site", ["search", "status"], {"per_day": 5000, "per_minute": 60}))
        self.assertEqual(oct(os.stat(os.path.join(root, "app", "app-public.token")).st_mode & 0o777), "0o600")
        again = self.run_it(root)
        self.assertEqual(again.returncode, 0); self.assertIn("already exists", again.stdout)
        self.assertEqual(len(json.load(open(cf))), 2)


if __name__ == "__main__":
    unittest.main()
