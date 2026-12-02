"""Tests for ops_jobs.py: a local fake gateway records calls; synthetic data only."""
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, HERE)
import ops_jobs  # noqa: E402

PAGES = [{"url_key": "a.example/1", "ranks": [1, 1, None]}, {"url_key": "b.example/2", "ranks": [2, None, None]},
         {"url_key": "c.example/3", "ranks": [None, 2, 1]}]


class Fake(BaseHTTPRequestHandler):
    calls = []
    hooks = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Fake.calls.append(body)
        if self.path == "/hook":
            Fake.hooks.append(body)
            self.send_response(204); self.end_headers(); return
        a = body.get("arguments", {})
        if self.headers.get("authorization") == "Bearer visitor-token" and self.path != "/mcp":
            ok = body["tool"] == "search" and a.get("sources") == "open"
            out = {"status": "ok", "results": [{"url": "https://a.example/"}]} if ok else {"status": "open_engines_only"}
            data = json.dumps(out).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
            self.wfile.write(data); return
        if self.path == "/mcp":
            m = body.get("method")
            modern = self.headers.get("mcp-protocol-version") == "2026-07-28"
            res = ({"supportedVersions": ["2026-07-28"], "resultType": "complete", "_meta": {"io.modelcontextprotocol/serverInfo": {"version": "9.9.9"}}} if m == "server/discover"
                   else {"tools": [{"name": "search"}, {"name": "read"}], **({"resultType": "complete", "ttlMs": 0, "cacheScope": "private"} if modern else {})} if m == "tools/list"
                   else {"protocolVersion": "2025-11-25", "serverInfo": {"version": "9.9.9"}})
            data = json.dumps({"jsonrpc": "2.0", "id": body.get("id"), "result": res}).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
            self.wfile.write(data); return
        if body["tool"] == "status":
            out = {"status": "ok", "version": "9.9.9"}
        elif body["tool"] == "serp" and a.get("action") == "compare":
            out = {"status": "ok", "conditions": [{"search_id": 1}, {"search_id": 2}, {"search_id": 3}], "pages": PAGES,
                   "grid_url": "https://app.example/grid?query=" + a["query"]}
        elif body["tool"] == "serp" and a.get("action") == "history":
            # like the real tool: rows carry results only when with_results is asked for
            s1 = {"id": 2, "device": "desktop", "session": "signed_out", "fetched_at": "t2", "left_out": {"ai_overview": 1}}
            s0 = {"id": 1, "device": "desktop", "session": "signed_out", "fetched_at": "t1", "left_out": {}}
            if a.get("with_results"):
                s1["results"] = [{"url_key": "a.example/1"}, {"url_key": "z.example/9"}]
                s0["results"] = [{"url_key": "a.example/1"}, {"url_key": "b.example/2"}]
            out = {"status": "ok", "searches": [s1, s0]}
        elif body["tool"] == "serp" and a.get("action") == "capture":
            out = {"status": "ok", "condition": "desktop/signed_out", "left_out": {"bing": "not_asked"},
                   "engines": {"google": {"status": "ok", "blocks": {"ad": 0, "local_pack": 1, "sponsored_listings": 1, "knowledge_panel": 0},
                                          "extraction": "parser", "page_shape": {"layout": "rso", "title_links": 7, "headings": ["Places"]}}}}
        elif body["tool"] == "serp" and a.get("action") == "answers":
            out = {"status": "partial", "summary": {"engines_answered": 1}, "budget": {"spent_usd_today": 0.01, "daily_usd_cap": 2},
                   "answers": [{"engine": "chatgpt", "status": "ok", "answer": "A long synthetic answer.", "cost_usd": 0.01, "cost_reported": True,
                                "citations": [{"url": "https://a.example/1", "check": {"verdict": "supported"}}, {"url": "https://b.example/2"}],
                                "citation_check": {"checked": 1, "supported": 1}},
                               {"engine": "gemini", "status": "answer_budget_exhausted"}]}
        elif body["tool"] == "serp" and a.get("surface") == "ai_mode":
            out = {"status": "ok", "answer_id": 3, "answer": "synthetic", "citations": [{"url": "https://a.example/1", "check": {"verdict": "partial"}}], "citation_check": {"checked": 1}}
        elif body["tool"] == "serp":
            out = {"status": "ok", "search_id": 7, "label": "import:other", "results": [{"rank": 1}], "page": {"session_seen_on_page": "signed_out"}}
        elif body["tool"] == "crawl":
            rendered = a.get("render") == "browser"
            out = {"status": "ok", "records": [{"url": a["url"], **({"fetched_via": "browser", "device": a.get("device")} if rendered else {"fetched_via": "http"})}],
                   **({"browser": {"device": a.get("device"), "pages_rendered": 1, "pages_refused": 0}} if rendered else {})}
        elif body["tool"] == "search":
            out = ({"status": "failed", "results": [], "engines": {"brave": {"state": "failed", "reason": "upstream_rate_limited", "retry_at": "t9"}}}
                   if a.get("engines") == ["brave"] else {"status": "ok", "results": [{"url": "https://a.example/"}],
                   **({"engines": {"google": {"state": "ok", "page_shape": {"location_shown": {"place": "Pittsburgh, PA", "basis": "footer"}}}}}
                      if a.get("engines") == ["google"] else {})})
        elif self.path == "/hook":
            out = {"ok": True}
        else:
            out = {"status": "ok", "results": []}
        data = json.dumps(out).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


class FakeSite(BaseHTTPRequestHandler):
    """The public site (APP_MODE=public) as JOB=site sees it: limits per X-Real-IP, a search cache, 404 elsewhere."""
    per_minute, hits, used, cache, mode = 5, {}, {}, set(), "public"

    def send_json(self, code, obj, extra=None):
        data = json.dumps(obj).encode()
        self.send_response(code); self.send_header("content-type", "application/json")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.send_header("content-length", str(len(data))); self.end_headers(); self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/about", "/privacy", "/terms"):
            self.send_response(200); self.send_header("content-type", "text/html"); self.end_headers(); self.wfile.write(b"<html></html>"); return
        if path == "/healthz":
            return self.send_json(200, {"status": "alive", **({"mode": FakeSite.mode} if FakeSite.mode else {})})
        if not path.startswith("/api/"):
            return self.send_json(404, {"status": "not_found"})
        ip = self.headers.get("x-real-ip") or "socket"
        FakeSite.hits[ip] = FakeSite.hits.get(ip, 0) + 1
        if ip != "socket" and FakeSite.hits[ip] > FakeSite.per_minute:   # only the test visitor is held to the small limit
            return self.send_json(429, {"status": "rate_limited", "retry_after_s": 42}, {"retry-after": "42"})
        if path == "/api/usage":
            return self.send_json(200, {"used": {"search": FakeSite.used.get(ip, 0), "job": 0}, "limits": {"search": 200, "job": 0}})
        if path != "/api/search":
            return self.send_json(404, {"status": "not_available_on_public_site"})
        q = self.path.split("q=", 1)[1]
        if q in FakeSite.cache:
            return self.send_json(200, {"status": "ok", "results": [{"engines": ["yacy"], "device": "desktop"}], "cached": True})
        FakeSite.cache.add(q); FakeSite.used[ip] = FakeSite.used.get(ip, 0) + 1
        return self.send_json(200, {"status": "ok", "engines": {"searxng": "ok", "yacy": "ok"},
                                    "results": [{"engines": ["yacy"], "device": "desktop"}], "cached": False})

    def log_message(self, *a):
        pass


class FakeApp(FakeSite):
    """The signed-in app: healthy, and not in public mode."""
    def do_GET(self):
        return self.send_json(200, {"status": "alive"}) if self.path == "/healthz" else self.send_json(404, {"status": "not_found"})


class OpsJobsTest(unittest.TestCase):
    def setUp(self):
        self.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.d = tempfile.mkdtemp()
        self.tok = os.path.join(self.d, "token"); open(self.tok, "w").write("synthetic-token\n")
        Fake.calls = []
        Fake.hooks = []

    def tearDown(self):
        self.srv.shutdown()

    def run_job(self, **env):
        e = {**os.environ, "GATEWAY_URL": "http://127.0.0.1:%d" % self.srv.server_port, "TOKEN_FILE": self.tok, "OUT_DIR": self.d, **env}
        return subprocess.run([sys.executable, os.path.join(HERE, "ops_jobs.py")], env=e, capture_output=True, text=True)

    def test_overlap_and_top(self):
        self.assertEqual(ops_jobs.overlap(PAGES, 0, 1), round(1 / 3, 3))
        self.assertEqual(ops_jobs.overlap(PAGES, 0, 2), 0.0)
        self.assertEqual(ops_jobs.top(PAGES, 1), ["a.example", "c.example"])
        self.assertEqual(ops_jobs.site_of("es.quora.example/q"), "quora.example")
        self.assertEqual(ops_jobs.site_of("www.dealer.example/used"), "dealer.example")
        self.assertEqual(ops_jobs.site_of("dealer.example/used"), "dealer.example")
        same_site = [{"url_key": "dealer.example/a", "ranks": [1, None, None]}, {"url_key": "www.dealer.example/b", "ranks": [None, None, 1]}]
        self.assertEqual(ops_jobs.overlap(same_site, 0, 2), 0.0)
        self.assertEqual(ops_jobs.site_overlap(same_site, 0, 2), 1.0)

    def test_check_and_import_jobs(self):
        p = self.run_job(JOB="check", QUERY="q", READ_URL="https://example.org/")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('"version": "9.9.9"', p.stdout)
        self.assertNotIn("synthetic-token", p.stdout)
        p = self.run_job(JOB="import", IMPORT_PAGES="q one|||H4sIAAAA;;;q two|||H4sIBBBB", IMP_DEVICE="mobile", IMP_SESSION="signed_out")
        self.assertEqual(p.returncode, 0, p.stderr)
        sent = [c["arguments"] for c in Fake.calls if c["tool"] == "serp"]
        self.assertEqual([s["query"] for s in sent], ["q one", "q two"])
        self.assertEqual((sent[0]["devices"], sent[0]["sessions"], sent[0]["html_gz_b64"]), (["mobile"], ["signed_out"], "H4sIAAAA"))
        self.assertNotIn("account", sent[0])

    def test_page_blocks_reads_the_google_engine_entry_not_the_registry_left_out(self):
        self.assertEqual(ops_jobs.page_blocks({"left_out": {"bing": "engine_unavailable"},
                                               "engines": {"google": {"blocks": {"ai_overview": 1, "ad": 0}}}}), {"ai_overview": 1})
        self.assertEqual(ops_jobs.page_blocks({"engine_outcomes": {"google": {"blocks": {"local_pack": 2}}}, "left_out": {}}), {"local_pack": 2})
        self.assertEqual(ops_jobs.page_blocks({"left_out": {"ai_overview": 1, "unresolved_links": 0}}), {"ai_overview": 1}, "imports")
        self.assertEqual(ops_jobs.page_blocks({"left_out": {"bing": "engine_unavailable"}}), {})
        self.assertTrue(ops_jobs.ai_shown({"engine_outcomes": {"google": {"blocks": {"ai_overview": 1}}}}))

    def test_report_names_each_source(self):
        run = os.path.join(self.d, "run"); os.makedirs(run)
        rep = {"job_id": "rj_x", "findings": [{"claim": "c", "citations": [{"source_id": "S1"}]}],
               "sources": [{"source_id": "S1", "source_type": {"type": "primary", "why": "x"}, "url": "https://a.example/", "coverage": "complete"}]}
        with open(os.path.join(run, "export-json.json"), "w") as f:
            json.dump({"content": json.dumps({"report": rep})}, f)
        p = self.run_job(JOB="report", PEEK=run)
        self.assertEqual(p.returncode, 0, p.stdout)
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["sources"], [{"id": "S1", "type": "primary", "url": "https://a.example/", "coverage": "complete"}])
        self.assertEqual(out["findings"][0]["cites"], ["S1"])

    def test_compare3_and_unknown_job(self):
        p = self.run_job(JOB="compare3", QUERIES="alpha;;;beta")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('"in_vs_off": 0.333', p.stdout)
        self.assertIn('"grid_url": "https://app.example/grid?query=alpha"', p.stdout)
        self.assertEqual(self.run_job(JOB="nope").returncode, 2)

    def test_drift_and_engines_alert_through_the_webhook(self):
        hook = "http://127.0.0.1:%d/hook" % self.srv.server_port
        p = self.run_job(JOB="drift", QUERIES="acme roadster", ALERT_WEBHOOK=hook)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('"top10_overlap": 0.333', p.stdout)
        self.assertEqual(Fake.hooks[-1]["job"], "drift")
        self.assertEqual(Fake.hooks[-1]["status"], "changed")
        self.assertEqual(Fake.hooks[-1]["summary"], "SerpVet drift: 1 of 1 queries changed")
        self.assertTrue(Fake.hooks[-1]["out"].startswith(self.d) and Fake.hooks[-1]["at"].endswith("Z"))
        self.assertEqual(Fake.hooks[-1]["changed"][0]["came"], ["z.example/9"])
        self.assertEqual(Fake.hooks[-1]["changed"][0]["blocks"], {"local_pack": 1, "sponsored_listings": 1}, "non-zero block counts only")
        self.assertEqual(Fake.hooks[-1]["changed"][0]["page"]["title_links"], 7)
        self.assertEqual(Fake.hooks[-1]["changed"][0]["page"]["extraction"], "parser")
        p = self.run_job(JOB="engines", ENGINES="bing,brave", GAP="0", ALERT_WEBHOOK=hook)
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertEqual([f["engine"] for f in Fake.hooks[-1]["failing"]], ["brave"])
        self.assertEqual(Fake.hooks[-1]["failing"][0]["reason"], "upstream_rate_limited")
        self.assertEqual(Fake.hooks[-1]["failing"][0]["retry_at"], "t9")
        n = len(Fake.hooks)
        p = self.run_job(JOB="engines", ENGINES="bing", GAP="0")
        self.assertIn('"alert": "nothing_to_send"', p.stdout)
        self.assertEqual(len(Fake.hooks), n, "no webhook set and nothing failing: nothing sent")
        p = self.run_job(JOB="engines", ENGINES="google,bing", GAP="0")
        rows = json.loads(p.stdout[p.stdout.index("{"):])["rows"]
        self.assertEqual(rows[0]["location_shown"], {"place": "Pittsburgh, PA", "basis": "footer"})
        self.assertNotIn("location_shown", rows[1], "engines without a page shape get no location_shown key")

    def run_site(self, **env):
        FakeSite.hits, FakeSite.used, FakeSite.cache, FakeSite.mode = {}, {}, set(), "public"
        site = HTTPServer(("127.0.0.1", 0), FakeSite); threading.Thread(target=site.serve_forever, daemon=True).start()
        app = HTTPServer(("127.0.0.1", 0), FakeApp); threading.Thread(target=app.serve_forever, daemon=True).start()
        vt = os.path.join(self.d, "visitor"); open(vt, "w").write("visitor-token\n")
        try:
            e = {"JOB": "site", "SITE_URL": "http://127.0.0.1:%d" % site.server_port, "APP_URL": "http://127.0.0.1:%d" % app.server_port,
                 "VISITOR_TOKEN_FILE": vt, "SITE_PER_MINUTE": "5", **env}
            p = self.run_job(**e)
            return p, json.loads(p.stdout[p.stdout.index("{"):])
        finally:
            site.shutdown(); app.shutdown()

    def test_site_acceptance_checks_limits_signed_in_app_and_visitor_refusals(self):
        p, out = self.run_site()
        self.assertEqual(out["status"], "ok", out)
        self.assertTrue(out["signed_in"]["ok"])
        self.assertTrue(out["limits"]["ok"], out["limits"])
        self.assertEqual(out["limits"]["refused_at_request"], 6)
        self.assertEqual(out["limits"]["retry_after_s"], "42")
        self.assertEqual(out["limits"]["cached_repeat"]["used_after"], 0)
        self.assertEqual(out["limits"]["fresh_search"]["used_after"], 1)
        self.assertTrue(out["gateway_as_visitor"]["all_refused"])
        self.assertEqual(out["gateway_as_visitor"]["open_search"]["status"], "ok")

    def test_site_fails_without_the_visitor_token(self):
        p, out = self.run_site(VISITOR_TOKEN_FILE=os.path.join(self.d, "absent"))
        self.assertEqual(out["status"], "failed")
        self.assertIn("missing", out["gateway_as_visitor"])

    def test_site_fails_when_the_limit_does_not_hold(self):
        p, out = self.run_site(SITE_PER_MINUTE="3")   # the site allows 5: refusal comes late
        self.assertEqual(out["status"], "failed")
        self.assertFalse(out["limits"]["ok"])

    def test_mcp_checks_both_protocol_eras(self):
        p = self.run_job(JOB="mcp")
        self.assertEqual(p.returncode, 0, p.stderr)
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "ok")
        self.assertEqual(out["modern"]["discover"]["supported"], ["2026-07-28"])
        self.assertEqual(out["modern"]["tools_list"]["cacheScope"], "private")
        self.assertEqual(out["legacy"]["initialize"]["protocolVersion"], "2025-11-25")
        self.assertEqual(out["legacy"]["tools_list"]["tools"], 2)
        self.assertNotIn("synthetic-token", p.stdout)

    def test_answers_reports_each_engine_without_the_answer_text(self):
        p = self.run_job(JOB="answers", QUESTION="best gooseneck kettle", ANSWER_ENGINES="chatgpt, gemini", TARGET_DOMAIN="brightkettle.example")
        self.assertEqual(p.returncode, 0, p.stderr)
        sent = [c["arguments"] for c in Fake.calls if c["tool"] == "serp"][0]
        self.assertEqual(sent, {"action": "answers", "query": "best gooseneck kettle", "answer_engines": ["chatgpt", "gemini"], "target_domain": "brightkettle.example"})
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual([e["status"] for e in out["engines"]], ["ok", "answer_budget_exhausted"])
        self.assertEqual(out["engines"][0]["verdicts"], ["supported", None])
        self.assertEqual(out["budget"]["daily_usd_cap"], 2)
        self.assertNotIn("A long synthetic answer", p.stdout)
        p = self.run_job(JOB="import", IMPORT_PAGES="q|||H4sIAAAA", IMP_SURFACE="ai_mode", IMP_SESSION="signed_in", IMP_ACCOUNT="dedicated_test", IMP_METHOD="browser_pane")
        self.assertEqual(p.returncode, 0, p.stderr)
        sent = [c["arguments"] for c in Fake.calls if c["tool"] == "serp"][-1]
        self.assertEqual((sent["surface"], sent["account"], sent["capture_method"]), ("ai_mode", "dedicated_test", "browser_pane"))
        self.assertIn('"verdicts": [', p.stdout)

    def test_crawl_runs_plain_then_rendered(self):
        p = self.run_job(JOB="crawl", CRAWL_URL="https://shop.example/item")
        self.assertEqual(p.returncode, 0, p.stderr)
        out = json.loads(p.stdout[p.stdout.index("{"):])
        self.assertEqual(out["status"], "ok")
        self.assertEqual(out["plain"]["fetched_via"], ["http"])
        self.assertEqual(out["rendered"]["fetched_via"], ["browser"])
        self.assertEqual(out["rendered"]["device"], ["mobile"])
        self.assertEqual(out["rendered"]["browser"]["pages_rendered"], 1)

    def test_a_job_error_alerts_and_exits_1(self):
        hook = "http://127.0.0.1:%d/hook" % self.srv.server_port
        p = self.run_job(JOB="peek", PEEK=os.path.join(self.d, "missing.json"), ALERT_WEBHOOK=hook)
        self.assertEqual(p.returncode, 1, p.stdout)
        self.assertIn('"status": "error"', p.stdout)
        self.assertEqual(Fake.hooks[-1]["status"], "error")
        self.assertEqual(Fake.hooks[-1]["job"], "peek")
        self.assertIn("FileNotFoundError", Fake.hooks[-1]["error"])
        self.assertNotIn("synthetic-token", json.dumps(Fake.hooks[-1]))
        n = len(Fake.hooks)
        p = self.run_job(JOB="peek", PEEK=os.path.join(self.d, "missing.json"))
        self.assertEqual(p.returncode, 1)
        self.assertIn('"alert": "not_configured"', p.stdout)
        self.assertEqual(len(Fake.hooks), n)


if __name__ == "__main__":
    unittest.main()


class FakeYacy(BaseHTTPRequestHandler):
    seen = []

    def log_message(self, *a):
        pass

    def do_GET(self):
        import base64
        ok = self.headers.get("Authorization") == "Basic " + base64.b64encode(b"admin:s3cret").decode()
        if not ok:
            self.send_response(401); self.send_header("WWW-Authenticate", 'Basic realm="yacy"'); self.end_headers(); return
        FakeYacy.seen.append(self.path)
        if self.path.startswith("/Crawler_p.html?"):
            body = b"started"
        elif self.path == "/Crawler_p.html":
            body = b'<input type="hidden" name="transactionToken" value="tok123">'
        elif self.path == "/api/status_p.json":
            body = json.dumps({"urlpublictextSize": 42, "localcrawlqueue": 3}).encode()
        elif self.path.startswith("/yacysearch.json"):
            body = json.dumps({"channels": [{"items": [{"link": "https://docs.example/a"}, {"link": "https://docs.example/b"}]}]}).encode()
        else:
            body = b"ok"
        self.send_response(200); self.end_headers(); self.wfile.write(body)


class YacyJob(unittest.TestCase):
    def test_token_and_crawl_query(self):
        self.assertEqual(ops_jobs.yacy_token('<form><input type="hidden" name="transactionToken" value="abc-1"></form>'), "abc-1")
        self.assertEqual(ops_jobs.yacy_token("<input value='z9' type=hidden name=transactionToken>"), "z9")
        self.assertTrue(ops_jobs.yaml_safe("Ab9+/="))
        self.assertFalse(ops_jobs.yaml_safe('a"b'))
        self.assertFalse(ops_jobs.yaml_safe("a\\b"))
        self.assertIsNone(ops_jobs.yacy_token("<form></form>"))
        q = ops_jobs.yacy_crawl_query("https://docs.example/", "abc-1", 1)
        self.assertIn("crawlingURL=https%3A%2F%2Fdocs.example%2F", q)
        self.assertIn("crawlingDepth=1", q)
        self.assertIn("range=domain", q)
        self.assertIn("transactionToken=abc-1", q)

    def test_job_logs_in_seeds_reports_index_and_searches_without_printing_the_password(self):
        srv = HTTPServer(("127.0.0.1", 0), FakeYacy)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        saved = {}

        class J:
            def save(self, name, obj):
                saved[name] = obj

        old = dict(ops_jobs.ENV)
        try:
            ops_jobs.ENV.update({"YACY_URL": "http://127.0.0.1:%d" % srv.server_address[1], "YACY_PASSWORD": "s3cret",
                                 "SEEDS": "https://docs.example/;;;not a url", "QUERY": "free threading"})
            out = ops_jobs.job_yacy(J())
            self.assertEqual(out["status"], "ok")
            self.assertEqual(out["anonymous"], 401)
            self.assertEqual(out["auth_schemes"], ["Basic"])
            self.assertEqual(out["admin_login"], 200)
            self.assertEqual(out["crawls"][0], {"seed": "https://docs.example/", "status": 200, "token": True})
            self.assertEqual(out["crawls"][1]["status"], "invalid_url")
            self.assertEqual(out["index"], {"urlpublictextSize": 42, "localcrawlqueue": 3})
            self.assertTrue(out["password_yaml_safe"])
            self.assertEqual(out["search"]["results"], 2)
            self.assertNotIn("s3cret", json.dumps(out))
            self.assertTrue(any("transactionToken=tok123" in p for p in FakeYacy.seen))
            ops_jobs.ENV["YACY_PASSWORD"] = "wrong"
            self.assertEqual(ops_jobs.job_yacy(J())["status"], "login_failed")
            ops_jobs.ENV.pop("YACY_PASSWORD")
            self.assertEqual(ops_jobs.job_yacy(J())["status"], "no_password")
        finally:
            ops_jobs.ENV.clear(); ops_jobs.ENV.update(old)
            srv.shutdown()


class FakeLlm(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        self.send_response(200); self.end_headers(); self.wfile.write(json.dumps({"data": [{"id": "qwen3-1.7b"}]}).encode())

    def do_POST(self):
        self.rfile.read(int(self.headers["content-length"]))
        self.send_response(200); self.end_headers()
        self.wfile.write(json.dumps({"choices": [{"message": {"content": "python 3.14 free threading\n- PEP 779 status\nfree-threaded build support"}}]}).encode())


class PlannerJob(unittest.TestCase):
    def test_lists_models_and_returns_queries(self):
        srv = HTTPServer(("127.0.0.1", 0), FakeLlm)
        threading.Thread(target=srv.serve_forever, daemon=True).start()

        class J:
            def save(self, name, obj):
                pass

        old = dict(ops_jobs.ENV)
        try:
            ops_jobs.ENV["PLANNER_URL"] = "http://127.0.0.1:%d/v1" % srv.server_address[1]
            out = ops_jobs.job_planner(J())
            self.assertEqual(out["status"], "ok")
            self.assertEqual(out["models"], ["qwen3-1.7b"])
            self.assertEqual(out["queries"], ["python 3.14 free threading", "PEP 779 status", "free-threaded build support"])
            ops_jobs.ENV["PLANNER_URL"] = "http://127.0.0.1:1/v1"
            self.assertEqual(ops_jobs.job_planner(J())["status"], "unreachable")
        finally:
            ops_jobs.ENV.clear(); ops_jobs.ENV.update(old)
            srv.shutdown()
