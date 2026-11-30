"""Tests for import_serp.py. Synthetic pages only; a local fake gateway records what it receives."""
import base64
import gzip
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import import_serp as im  # noqa: E402

PAGE = ('<html><head><title>acme roadster price - Google Search</title><style>.x{color:red}</style>'
        '<script>var big = "' + 'x' * 5000 + '";</script></head><body><img src="data:image/png;base64,' + 'A' * 3000 + '">'
        '<svg><path d="M0"/></svg><div id="search"><a href="https://www.example.org/r"><h3>Acme</h3></a></div></body></html>')


class Fake(BaseHTTPRequestHandler):
    seen = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        Fake.seen.append((self.headers["authorization"], body))
        out = {"status": "ok", "search_id": len(Fake.seen), "condition": "mobile/signed_in", "results": [{"rank": 1}]}
        data = json.dumps(out).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(data))); self.end_headers()
        self.wfile.write(data)

    def log_message(self, *a):
        pass


class ImportSerpTest(unittest.TestCase):
    def test_slim_and_title(self):
        s = im.slim(PAGE)
        self.assertNotIn("<script", s); self.assertNotIn("<style", s); self.assertNotIn("<svg", s); self.assertNotIn("data:image", s)
        self.assertIn('id="search"', s)
        self.assertEqual(im.query_from_title(PAGE), "acme roadster price")

    def test_sends_gzipped_page_with_session_and_account(self):
        srv = HTTPServer(("127.0.0.1", 0), Fake); threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            d = tempfile.mkdtemp()
            page, tok = os.path.join(d, "q1.html"), os.path.join(d, "t")
            open(page, "w").write(PAGE); open(tok, "w").write("synthetic-token\n")
            rc = im.main([page, "--gateway", "http://127.0.0.1:%d" % srv.server_port, "--token-file", tok, "--device", "mobile",
                          "--session", "signed_in", "--account", "dedicated_test", "--method", "devtools_save"])
            self.assertEqual(rc, 0)
            auth, body = Fake.seen[-1]
            self.assertEqual(auth, "Bearer synthetic-token")
            args = body["arguments"]
            self.assertEqual(body["tool"], "serp"); self.assertEqual(args["action"], "import")
            self.assertEqual((args["devices"], args["sessions"], args["account"], args["capture_method"], args["query"]),
                             (["mobile"], ["signed_in"], "dedicated_test", "devtools_save", "acme roadster price"))
            html = gzip.decompress(base64.b64decode(args["html_gz_b64"])).decode()
            self.assertIn('id="search"', html); self.assertNotIn("<script", html)
            self.assertLess(len(args["html_gz_b64"]), 16000)
        finally:
            srv.shutdown()


if __name__ == "__main__":
    unittest.main()
