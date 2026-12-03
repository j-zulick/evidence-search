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
    """The public site: per-visitor (X-Real-IP) minute limit, a search cache, a daily count, 404 elsewhere."""
    seen, per_minute, hits, used, cache, proxy_limit = 0, 5, {}, {}, set(), None

    def log_message(self, *a):
        pass

    def send(self, code, obj=None, html=False, extra=None):
        data = b"<!doctype html>" if html else json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "text/html" if html else "application/json")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("content-length", str(len(data))); self.end_headers(); self.wfile.write(data)

    def do_GET(self):
        p = self.path.split("?")[0]
        if p in ("/", "/about", "/privacy", "/terms"):
            return self.send(200, html=True)
        if p == "/healthz":
            return self.send(200, {"status": "alive", "mode": "public"})
        if not p.startswith("/api/"):
            return self.send(404, {"status": "not_found"})
        ip = self.headers.get("x-real-ip") or "socket"
        App.hits[ip] = App.hits.get(ip, 0) + 1
        if App.proxy_limit is not None and App.hits[ip] > App.proxy_limit:   # a reverse proxy's own limit: HTML, no Retry-After
            return self.send(429, html=True)
        if ip != "socket" and App.hits[ip] > App.per_minute:   # only the job's test visitor is held to the small limit
            return self.send(429, {"status": "rate_limited", "retry_after_s": 42}, extra={"retry-after": "42"})
        if p == "/api/usage":
            return self.send(200, {"used": {"search": App.used.get(ip, 0), "job": 0}, "limits": {"search": 200, "job": 0}})
        if p == "/api/search":
            App.seen += 1
            q = self.path.split("q=", 1)[1]
            cached = q in App.cache
            if not cached:
                App.cache.add(q); App.used[ip] = App.used.get(ip, 0) + 1
            return self.send(200, {"status": "ok", "results": [{"url": "https://docs.example/a", "engines": ["brave", "yacy"], "device": "desktop"}],
                                   "engines": {"searxng": "results", "yacy": "results"}, "cached": cached})
        return self.send(404, {"status": "not_available_on_public_site"})


class SignedInApp(BaseHTTPRequestHandler):
    """The signed-in app next to it: healthy, not in public mode (or broken, when the test says so)."""
    down = False

    def log_message(self, *a):
        pass

    def do_GET(self):
        code, obj = (503, {"status": "down"}) if SignedInApp.down else (200, {"status": "alive"})
        data = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
        self.wfile.write(data)


class Hook(BaseHTTPRequestHandler):
    """An alert webhook that keeps what it receives."""
    bodies = []

    def log_message(self, *a):
        pass

    def do_POST(self):
        Hook.bodies.append(json.loads(self.rfile.read(int(self.headers.get("content-length") or 0)) or b"{}"))
        self.send_response(204); self.end_headers()


class Gateway(BaseHTTPRequestHandler):
    calls = []
    leak = False

    def log_message(self, *a):
        pass

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Gateway.calls.append((self.headers.get("authorization"), body))
        a = body.get("arguments", {})
        if body["tool"] == "status":
            out = {"status": "ok", "version": "9.9.9"}
            data = json.dumps(out).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
            self.wfile.write(data); return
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
        self.app, self.gw, self.signed_in = serve(App), serve(Gateway), serve(SignedInApp)
        App.seen, App.per_minute, App.hits, App.used, App.cache, App.proxy_limit = 0, 5, {}, {}, set(), None
        Gateway.calls, Gateway.leak, SignedInApp.down, Hook.bodies = [], False, False, []
        self.d = tempfile.mkdtemp()
        self.tok = os.path.join(self.d, "bench.token"); open(self.tok, "w").write("bench-token\n")
        self.vis = os.path.join(self.d, "app-public.token"); open(self.vis, "w").write("visitor-token\n")

    def tearDown(self):
        self.app.shutdown(); self.gw.shutdown(); self.signed_in.shutdown()

    def run_job(self, **env):
        e = {**os.environ, "JOB": "site", "GATEWAY_URL": "http://127.0.0.1:%d" % self.gw.server_port, "TOKEN_FILE": self.tok, "OUT_DIR": self.d,
             "SITE_URL": "http://127.0.0.1:%d" % self.app.server_port, "VISITOR_TOKEN_FILE": self.vis,
             "APP_URL": "http://127.0.0.1:%d" % self.signed_in.server_port, "SITE_PER_MINUTE": "5", **env}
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
        self.assertEqual({a for a, b in Gateway.calls if b["tool"] != "status"}, {"Bearer visitor-token"}, "refusal checks use the visitor's token only")
        lim = out["limits"]
        self.assertTrue(lim["ok"], lim)
        self.assertEqual((lim["refused_at_request"], lim["retry_after_s"], lim["daily_limit"]), (6, "42", 200))
        self.assertEqual((lim["refused_by"], lim["fresh_window_pause_s"]), ("app", 0), "an internal address needs no pause")
        self.assertEqual((lim["cached_repeat"]["cached"], lim["cached_repeat"]["used_after"]), (True, 0), "a cached repeat costs no daily search")
        self.assertEqual((lim["fresh_search"]["cached"], lim["fresh_search"]["used_after"]), (False, 1), "a fresh search costs one")
        self.assertTrue(out["signed_in"]["ok"]); self.assertEqual(out["signed_in"]["gateway_status"], "ok")
        self.assertNotIn("visitor-token", p.stdout); self.assertNotIn("bench-token", p.stdout)

    def test_site_fails_when_the_gateway_lets_a_visitor_through(self):
        Gateway.leak = True
        p = self.run_job()
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed")
        self.assertFalse(out["gateway_as_visitor"]["all_refused"])

    def test_site_without_a_visitor_token_fails(self):
        p = self.run_job(VISITOR_TOKEN_FILE=os.path.join(self.d, "missing"))
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed"); self.assertTrue(out["gateway_as_visitor"].startswith("missing"))

    def test_a_second_run_soon_after_still_passes(self):
        first = json.loads(self.run_job().stdout.split("\n", 1)[1])
        App.hits = {}                       # a new minute; the cache and daily counts stay
        import time; time.sleep(1.1)        # the fresh query carries the time to the second
        second = json.loads(self.run_job().stdout.split("\n", 1)[1])
        self.assertEqual((first["status"], second["status"]), ("ok", "ok"), second["limits"])

    def test_site_fails_when_the_minute_limit_does_not_hold(self):
        p = self.run_job(SITE_PER_MINUTE="3")   # the site allows 5, so the refusal comes late
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed"); self.assertFalse(out["limits"]["ok"])

    def test_site_fails_when_a_proxy_in_front_refuses_before_the_app_limit(self):
        App.proxy_limit = 3                  # e.g. an nginx limit_req stricter than the site's own per-minute limit
        p = self.run_job()
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed")
        self.assertEqual((out["limits"]["refused_by"], out["limits"]["retry_after_s"]), ("proxy", None))

    def test_a_pause_starts_the_limits_on_a_fresh_window(self):
        p = self.run_job(SITE_LIMIT_PAUSE="1")
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual((out["status"], out["limits"]["fresh_window_pause_s"]), ("ok", 1), out["limits"])

    def test_a_failed_site_check_exits_1_and_alerts(self):
        hook = serve(Hook)
        try:
            SignedInApp.down = True
            p = self.run_job(ALERT_WEBHOOK="http://127.0.0.1:%d/hook" % hook.server_port)
            out = json.loads(p.stdout[p.stdout.index("{"):])
            self.assertEqual((p.returncode, out["status"], out["alert"]), (1, "failed", "sent_204"), p.stdout[-400:])
            self.assertEqual(len(Hook.bodies), 1)
            self.assertEqual((Hook.bodies[0]["job"], Hook.bodies[0]["status"]), ("site", "failing"))
            self.assertIn("signed_in", Hook.bodies[0]["failing"]); self.assertIn("signed_in", Hook.bodies[0]["summary"])
        finally:
            hook.shutdown()

    def test_site_fails_when_the_signed_in_app_is_down(self):
        SignedInApp.down = True
        p = self.run_job()
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "failed"); self.assertFalse(out["signed_in"]["ok"])

class StackPassesSiteSettingsTest(unittest.TestCase):
    def test_every_job_site_setting_reaches_the_container(self):
        import re, yaml
        stack = yaml.safe_load(open(os.path.join(ROOT, "deploy", "komodo", "serpvet-ops.stack.yaml")))
        env = next(svc["environment"] for svc in stack["services"].values() if isinstance(svc.get("environment"), dict) and "JOB" in svc["environment"])
        src = open(os.path.join(HERE, "ops_jobs.py")).read()
        start = src.index("def job_site(")
        used = set(re.findall(r'env\("([A-Z_]+)"', src[start:src.index("\ndef ", start + 10)]))
        self.assertTrue(used >= {"SITE_URL", "SITE_PER_MINUTE", "SITE_LIMIT_PAUSE"}, used)
        used = {n for n in used if not n.endswith("_FILE")}  # container paths with fixed defaults, not settings
        self.assertEqual(sorted(used - set(env)), [], "settings JOB=site reads but the stack file doesn't pass")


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


class MakeOperatorClientTest(unittest.TestCase):
    """The make-operator-client command from deploy/komodo/serpvet-ops.stack.yaml, run on a temporary directory."""

    def run_it(self, root, **env):
        import yaml
        stack = yaml.safe_load(open(os.path.join(ROOT, "deploy", "komodo", "serpvet-ops.stack.yaml")))
        code = stack["services"]["make-operator-client"]["command"][2]
        code = code.replace('"/secrets/clients.json"', repr(os.path.join(root, "clients.json"))).replace('f"/secrets/{cid}.token"', 'os.path.join(%r, cid + ".token")' % root)
        code = code.replace("os.chown(tf, *owner)", "print('OWNER', owner)").replace("os.chown(b, st.st_uid, st.st_gid)", "pass").replace("os.chown(tmp, st.st_uid, st.st_gid)", "pass")
        code = code.replace('open("/host-passwd")', "open(%r)" % os.path.join(root, "passwd"))
        e = {k: v for k, v in os.environ.items() if not k.startswith("OPERATOR_CLIENT")}
        e.update({"SECRETS_HOST_DIR": "/srv/x/secrets", **env})
        return subprocess.run([sys.executable, "-c", code], env=e, capture_output=True, text=True)

    def setUp(self):
        try:
            import yaml  # noqa: F401
        except ImportError:
            self.skipTest("pyyaml not installed")
        self.root = tempfile.mkdtemp(); self.cf = os.path.join(self.root, "clients.json")
        open(os.path.join(self.root, "passwd"), "w").write("root:x:0:0:root:/root:/bin/bash\nops:x:1000:1000::/home/ops:/bin/bash\n")
        json.dump([{"id": "serpvet-bench", "token_sha256": "0" * 64, "tools": ["search"]}], open(self.cf, "w"))
        self.ok = {"OPERATOR_CLIENT": "create", "OPERATOR_CLIENT_ID": "app-one", "OPERATOR_CLIENT_TOOLS": "search,read,research,export,verify,crawl,status",
                   "OPERATOR_CLIENT_PER_DAY": "500", "OPERATOR_CLIENT_TOOL_LIMITS": "search=200"}

    def test_does_nothing_unless_asked(self):
        p = self.run_it(self.root, **{**self.ok, "OPERATOR_CLIENT": ""})
        self.assertEqual(p.returncode, 0); self.assertIn("nothing to do", p.stdout)
        self.assertEqual(len(json.load(open(self.cf))), 1)

    def test_creates_once_with_limits_and_never_prints_the_token(self):
        p = self.run_it(self.root, **self.ok)
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        tf = os.path.join(self.root, "app-one.token"); token = open(tf).read()
        self.assertEqual(len(token), 64); self.assertNotIn(token, p.stdout + p.stderr)
        self.assertIn("created, token 64 chars in /srv/x/secrets/app-one.token (mode 600, owner root)", p.stdout)
        self.assertIn("OWNER (0, 0)", p.stdout)
        self.assertEqual(oct(os.stat(tf).st_mode & 0o777), "0o600")
        c = json.load(open(self.cf))[-1]
        self.assertEqual((c["id"], c["tools"], c["limits"]), ("app-one", ["search", "read", "research", "export", "verify", "crawl", "status"], {"per_day": 500, "tools": {"search": 200}}))
        self.assertEqual(len([f for f in os.listdir(self.root) if ".bak-" in f]), 1)
        again = self.run_it(self.root, **self.ok)
        self.assertEqual(again.returncode, 0); self.assertIn("already exists", again.stdout)
        self.assertEqual(len(json.load(open(self.cf))), 2); self.assertEqual(open(tf).read(), token)

    def test_refuses_paid_tools_unless_allowed(self):
        p = self.run_it(self.root, **{**self.ok, "OPERATOR_CLIENT_TOOLS": "search,serp,track,status", "OPERATOR_CLIENT_TOOL_LIMITS": ""})
        self.assertEqual(p.returncode, 1); self.assertIn("serp,track", p.stdout); self.assertIn("nothing changed", p.stdout)
        self.assertEqual(len(json.load(open(self.cf))), 1); self.assertFalse(os.path.exists(os.path.join(self.root, "app-one.token")))
        p = self.run_it(self.root, **{**self.ok, "OPERATOR_CLIENT_TOOLS": "search,serp,status", "OPERATOR_CLIENT_TOOL_LIMITS": "serp=20", "OPERATOR_CLIENT_PAID": "yes"})
        self.assertEqual(p.returncode, 0, p.stdout)
        self.assertEqual(json.load(open(self.cf))[-1]["limits"], {"per_day": 500, "tools": {"serp": 20}})

    def test_owner_from_host_passwd(self):
        p = self.run_it(self.root, **{**self.ok, "OPERATOR_CLIENT_OWNER": "ops"})
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("OWNER (1000, 1000)", p.stdout); self.assertIn("(mode 600, owner ops)", p.stdout)
        for bad in ("nobody-here", "Bad Name"):
            root = tempfile.mkdtemp(); open(os.path.join(root, "passwd"), "w").write(open(os.path.join(self.root, "passwd")).read())
            json.dump([], open(os.path.join(root, "clients.json"), "w"))
            q = self.run_it(root, **{**self.ok, "OPERATOR_CLIENT_OWNER": bad})
            self.assertEqual(q.returncode, 1, q.stdout); self.assertIn("nothing changed", q.stdout)
            self.assertEqual(json.load(open(os.path.join(root, "clients.json"))), []); self.assertFalse(os.path.exists(os.path.join(root, "app-one.token")))

    def test_owner_mode_gives_an_existing_token_file_to_a_host_user(self):
        self.assertEqual(self.run_it(self.root, **self.ok).returncode, 0)
        tf = os.path.join(self.root, "app-one.token"); token = open(tf).read(); before = open(self.cf).read()
        p = self.run_it(self.root, OPERATOR_CLIENT="owner", OPERATOR_CLIENT_ID="app-one", OPERATOR_CLIENT_OWNER="ops")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("OWNER (1000, 1000)", p.stdout); self.assertIn("now owned by ops (mode 600); token unchanged", p.stdout)
        self.assertEqual(open(tf).read(), token); self.assertEqual(open(self.cf).read(), before); self.assertNotIn(token, p.stdout)
        self.assertEqual(oct(os.stat(tf).st_mode & 0o777), "0o600")
        for env, why in (({"OPERATOR_CLIENT_ID": "nobody", "OPERATOR_CLIENT_OWNER": "ops"}, "no client nobody"),
                         ({"OPERATOR_CLIENT_ID": "app-one", "OPERATOR_CLIENT_OWNER": "nobody-here"}, "no user nobody-here"),
                         ({"OPERATOR_CLIENT_ID": "serpvet-bench", "OPERATOR_CLIENT_OWNER": "ops"}, "managed by its own service")):
            q = self.run_it(self.root, OPERATOR_CLIENT="owner", **env)
            self.assertEqual(q.returncode, 1, q.stdout); self.assertIn(why, q.stdout); self.assertIn("nothing changed", q.stdout)

    def test_update_changes_tools_and_limits_and_keeps_the_token(self):
        self.assertEqual(self.run_it(self.root, **self.ok).returncode, 0)
        tf = os.path.join(self.root, "app-one.token"); token = open(tf).read(); sha = json.load(open(self.cf))[-1]["token_sha256"]
        up = {**self.ok, "OPERATOR_CLIENT": "update", "OPERATOR_CLIENT_TOOLS": "search,serp,read,status", "OPERATOR_CLIENT_TOOL_LIMITS": "search=200,serp=50"}
        p = self.run_it(self.root, **up)
        self.assertEqual(p.returncode, 1); self.assertIn("serp", p.stdout); self.assertIn("nothing changed", p.stdout)   # paid tools still need PAID=yes
        p = self.run_it(self.root, **{**up, "OPERATOR_CLIENT_PAID": "yes"})
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr); self.assertIn("app-one: updated", p.stdout); self.assertIn("token unchanged", p.stdout)
        c = json.load(open(self.cf))[-1]
        self.assertEqual((c["tools"], c["limits"], c["token_sha256"]), (["search", "serp", "read", "status"], {"per_day": 500, "tools": {"search": 200, "serp": 50}}, sha))
        self.assertEqual(open(tf).read(), token); self.assertNotIn(token, p.stdout)
        again = self.run_it(self.root, **{**up, "OPERATOR_CLIENT_PAID": "yes"})
        self.assertEqual(again.returncode, 0); self.assertIn("nothing changed", again.stdout)
        missing = self.run_it(self.root, **{**up, "OPERATOR_CLIENT_PAID": "yes", "OPERATOR_CLIENT_ID": "nobody"})
        self.assertEqual(missing.returncode, 1); self.assertIn("no client nobody", missing.stdout)

    def test_list_shows_tools_never_tokens(self):
        self.assertEqual(self.run_it(self.root, **self.ok).returncode, 0)
        token = open(os.path.join(self.root, "app-one.token")).read(); sha = json.load(open(self.cf))[-1]["token_sha256"]
        p = self.run_it(self.root, OPERATOR_CLIENT="list")
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr)
        self.assertIn("serpvet-bench: tools search", p.stdout); self.assertIn("app-one: tools search,read,research", p.stdout)
        self.assertNotIn(token, p.stdout); self.assertNotIn(sha, p.stdout); self.assertNotIn("0" * 64, p.stdout)

    def test_grant_adds_tools_and_keeps_limits_and_token(self):
        self.assertEqual(self.run_it(self.root, **self.ok).returncode, 0)
        before = json.load(open(self.cf))[-1]
        g = {"OPERATOR_CLIENT": "grant", "OPERATOR_CLIENT_ID": "app-one", "OPERATOR_CLIENT_TOOLS": "grounded_answer"}
        p = self.run_it(self.root, **g)
        self.assertEqual(p.returncode, 1); self.assertIn("grounded_answer", p.stdout); self.assertIn("nothing changed", p.stdout)
        p = self.run_it(self.root, **{**g, "OPERATOR_CLIENT_PAID": "yes"})
        self.assertEqual(p.returncode, 0, p.stdout + p.stderr); self.assertIn("app-one: granted grounded_answer", p.stdout)
        after = json.load(open(self.cf))[-1]
        self.assertEqual(after["tools"], before["tools"] + ["grounded_answer"])
        self.assertEqual((after["limits"], after["token_sha256"]), (before["limits"], before["token_sha256"]))
        again = self.run_it(self.root, **{**g, "OPERATOR_CLIENT_PAID": "yes"})
        self.assertEqual(again.returncode, 0); self.assertIn("nothing changed", again.stdout)
        self.assertEqual(self.run_it(self.root, **{**g, "OPERATOR_CLIENT_PAID": "yes", "OPERATOR_CLIENT_ID": "nobody"}).returncode, 1)

    def test_refuses_bad_input(self):
        for bad in ({"OPERATOR_CLIENT_ID": "Bad Id"}, {"OPERATOR_CLIENT_ID": "public-site"}, {"OPERATOR_CLIENT_PER_DAY": ""},
                    {"OPERATOR_CLIENT_TOOLS": ""}, {"OPERATOR_CLIENT_TOOL_LIMITS": "crawl=x"}, {"OPERATOR_CLIENT_TOOL_LIMITS": "google_search=5"},
                    {"OPERATOR_CLIENT_PER_DAY": "0"}):
            p = self.run_it(self.root, **{**self.ok, **bad})
            self.assertEqual(p.returncode, 1, (bad, p.stdout, p.stderr)); self.assertIn("nothing changed", p.stdout)
        self.assertEqual(len(json.load(open(self.cf))), 1)


if __name__ == "__main__":
    unittest.main()
