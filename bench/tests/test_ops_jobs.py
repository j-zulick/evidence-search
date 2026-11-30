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

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Fake.calls.append(body)
        a = body.get("arguments", {})
        if body["tool"] == "status":
            out = {"status": "ok", "version": "9.9.9"}
        elif body["tool"] == "serp" and a.get("action") == "compare":
            out = {"status": "ok", "conditions": [{"search_id": 1}, {"search_id": 2}, {"search_id": 3}], "pages": PAGES}
        elif body["tool"] == "serp":
            out = {"status": "ok", "search_id": 7, "label": "import:other", "results": [{"rank": 1}], "page": {"session_seen_on_page": "signed_out"}}
        else:
            out = {"status": "ok", "results": []}
        data = json.dumps(out).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


class OpsJobsTest(unittest.TestCase):
    def setUp(self):
        self.srv = HTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()
        self.d = tempfile.mkdtemp()
        self.tok = os.path.join(self.d, "token"); open(self.tok, "w").write("synthetic-token\n")
        Fake.calls = []

    def tearDown(self):
        self.srv.shutdown()

    def run_job(self, **env):
        e = {**os.environ, "GATEWAY_URL": "http://127.0.0.1:%d" % self.srv.server_port, "TOKEN_FILE": self.tok, "OUT_DIR": self.d, **env}
        return subprocess.run([sys.executable, os.path.join(HERE, "ops_jobs.py")], env=e, capture_output=True, text=True)

    def test_overlap_and_top(self):
        self.assertEqual(ops_jobs.overlap(PAGES, 0, 1), round(1 / 3, 3))
        self.assertEqual(ops_jobs.overlap(PAGES, 0, 2), 0.0)
        self.assertEqual(ops_jobs.top(PAGES, 1), ["a.example", "c.example"])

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

    def test_compare3_and_unknown_job(self):
        p = self.run_job(JOB="compare3", QUERIES="alpha;;;beta")
        self.assertEqual(p.returncode, 0, p.stderr)
        self.assertIn('"in_vs_off": 0.333', p.stdout)
        self.assertEqual(self.run_job(JOB="nope").returncode, 2)


if __name__ == "__main__":
    unittest.main()
