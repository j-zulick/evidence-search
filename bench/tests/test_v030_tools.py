"""Tests for langfuse_scores.py and comparison_case.py. Synthetic data only; no network beyond a local fake server."""
import base64
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
import comparison_case as cc  # noqa: E402
import langfuse_scores as lf  # noqa: E402

SCORES = {"aggregate": {"ours": {"items": 5, "completion_rate": 1.0, "completeness": 0.812, "unsupported_claim_rate": 0.0,
                                 "citation_existence": None, "trap_hits": 0, "median_wall_s": 50.2, "flag": True}}}


class FakeLangfuse(BaseHTTPRequestHandler):
    store = {}
    scores = {}
    auth_seen = []
    refuse_traces = False
    v3 = False

    def log_message(self, *a):
        pass

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        FakeLangfuse.auth_seen.append(self.headers.get("Authorization"))
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        ok, errors = [], []
        for ev in body["batch"]:
            if ev["type"] == "trace-create":
                if FakeLangfuse.refuse_traces:   # what current Langfuse does with legacy trace events
                    errors.append({"id": ev["id"], "status": 410, "message": "gone"}); continue
                FakeLangfuse.store.setdefault(ev["body"]["id"], [])
            elif ev["type"] == "score-create":
                if not FakeLangfuse.refuse_traces:
                    FakeLangfuse.store.setdefault(ev["body"]["traceId"], []).append({"name": ev["body"]["name"], "value": ev["body"]["value"]})
                FakeLangfuse.scores[ev["body"]["id"]] = {"id": ev["body"]["id"], "name": ev["body"]["name"], "value": ev["body"]["value"]}
            ok.append({"id": ev["id"], "status": 201})
        self._send(207, {"successes": ok, "errors": errors})

    def do_GET(self):
        if self.path.startswith("/api/public/v3/scores"):
            from urllib.parse import urlsplit, parse_qs
            want = set(parse_qs(urlsplit(self.path).query).get("id", [""])[0].split(","))
            if not FakeLangfuse.v3:
                return self._send(404, {"message": "not found"})
            return self._send(200, {"data": [v for k, v in FakeLangfuse.scores.items() if k in want], "meta": {"limit": 100}})
        if self.path.startswith("/api/public/scores/"):
            if FakeLangfuse.v3:   # Langfuse v4: the old reads are gone
                return self._send(410, {"message": "gone"})
            sid = self.path.rsplit("/", 1)[-1]
            return self._send(200, FakeLangfuse.scores[sid]) if sid in FakeLangfuse.scores else self._send(404, {"message": "not found"})
        trace_id = self.path.rsplit("/", 1)[-1]
        if trace_id not in FakeLangfuse.store:
            return self._send(404, {"message": "not found"})
        self._send(200, {"id": trace_id, "scores": FakeLangfuse.store[trace_id]})


class LangfuseScores(unittest.TestCase):
    def test_build_sends_only_numeric_metrics_with_stable_ids(self):
        a, b = lf.build(SCORES, "run1"), lf.build(SCORES, "run1")
        names = [r["name"] for r in a]
        self.assertIn("completeness", names)
        self.assertNotIn("citation_existence", names)  # None is left out, never sent as zero
        self.assertNotIn("flag", names)
        self.assertEqual([r["id"] for r in a], [r["id"] for r in b])
        self.assertNotEqual(a[0]["id"], lf.build(SCORES, "run2")[0]["id"])
        self.assertEqual(len({r["traceId"] for r in a}), 1)

    def test_local_file_first(self):
        with tempfile.TemporaryDirectory() as d:
            path = lf.write_local(lf.build(SCORES, "run1"), d)
            lines = [json.loads(l) for l in open(path, encoding="utf-8")]
            self.assertEqual(len(lines), 5)
            self.assertTrue(all(l["dataType"] == "NUMERIC" for l in lines))

    def test_missing_keys_stop_before_any_request(self):
        with self.assertRaises(SystemExit) as e:
            lf.push(lf.build(SCORES, "run1"), env={"LANGFUSE_HOST": "http://127.0.0.1:9"})
        self.assertIn("LANGFUSE_PUBLIC_KEY", str(e.exception))

    def test_trace_event_refused_scores_still_sent_and_read_back(self):
        FakeLangfuse.store, FakeLangfuse.scores, FakeLangfuse.auth_seen, FakeLangfuse.refuse_traces, FakeLangfuse.v3 = {}, {}, [], True, True
        srv = HTTPServer(("127.0.0.1", 0), FakeLangfuse)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            env = {"LANGFUSE_HOST": f"http://127.0.0.1:{srv.server_port}", "LANGFUSE_PUBLIC_KEY": "pk-test", "LANGFUSE_SECRET_KEY": "sk-test"}
            recs = lf.build(SCORES, "run1")
            out = lf.push(recs, env=env)
            self.assertEqual((out["status"], out["traces"], out["trace_create"]), ("sent", 0, "refused (HTTP 410)"))
            self.assertEqual(lf.verify(recs, env=env, tries=1, wait=0)["status"], "verified")
        finally:
            FakeLangfuse.refuse_traces = FakeLangfuse.v3 = False
            srv.shutdown()

    def test_push_and_read_back(self):
        FakeLangfuse.store, FakeLangfuse.scores, FakeLangfuse.auth_seen = {}, {}, []
        srv = HTTPServer(("127.0.0.1", 0), FakeLangfuse)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            env = {"LANGFUSE_HOST": f"http://127.0.0.1:{srv.server_port}", "LANGFUSE_PUBLIC_KEY": "pk-test", "LANGFUSE_SECRET_KEY": "sk-test"}
            recs = lf.build(SCORES, "run1")
            self.assertEqual(lf.push(recs, env=env)["status"], "sent")
            self.assertEqual(FakeLangfuse.auth_seen[0], "Basic " + base64.b64encode(b"pk-test:sk-test").decode())
            self.assertEqual(lf.verify(recs, env=env, tries=1, wait=0)["status"], "verified")
            # a value Langfuse holds differently is reported, not accepted
            tid = recs[0]["traceId"]
            FakeLangfuse.scores[recs[0]["id"]]["value"] = 0.5
            out = lf.verify(recs, env=env, tries=1, wait=0)
            self.assertEqual(out["status"], "mismatch")
            self.assertIn("different", out["traces"][tid].values())
        finally:
            srv.shutdown()


def _entry(device, session, status="ok", search_id=1, engines=None, left_out=None):
    return {"condition": f"{device}/{session}", "status": status, "search_id": search_id,
            "engines": engines if engines is not None else {"google": {"state": "results"}, "bing": {"state": "zero_results"}},
            "left_out": left_out or {}}


def _fake_caller(answers):
    def caller(gw, token, tool, args):
        assert tool == "serp" and args["action"] == "capture" and args["devices"] == cc.DEVICES and len(args["sessions"]) == 1
        return answers[args["sessions"][0]]
    return caller


class ComparisonCase(unittest.TestCase):
    ANSWERS = {
        "signed_out": {"status": "ok", "captured": [_entry(d, "signed_out", search_id=i + 1, engines={"google": {"state": "results", "results": 7}} if d == "desktop" else {"google": {"state": "zero_results", "results": 0}}) for i, d in enumerate(cc.DEVICES)],
                       "conditions": [{"condition": f"{d}/signed_out/any/en"} for d in cc.DEVICES],
                       "pages": [{"url_key": "a", "ranks": [1, 2, None]}, {"url_key": "b", "ranks": [2, 1, 1]}]},
        "signed_in": {"status": "no_saved_searches",
                      "captured": [_entry(d, "signed_in", status="no_engines", search_id=None, engines={},
                                          left_out={"google": "session_not_supported"}) for d in cc.DEVICES]},
        "signed_in_unpersonalized": {"status": "http_401", "error": True},
    }

    def test_cells_are_marked_from_their_own_answer_only(self):
        with tempfile.TemporaryDirectory() as d:
            cells = cc.run("http://gw", "t", "trail shoes", d, caller=_fake_caller(self.ANSWERS))
            self.assertTrue(all(cells[f"{dev}/signed_out"]["observed"] for dev in cc.DEVICES))
            self.assertEqual(cells["desktop/signed_out"]["engines_with_results"], ["google"])
            self.assertEqual((cells["desktop/signed_out"]["results"], cells["mobile/signed_out"]["results"]), (7, 0))
            self.assertFalse(cells["mobile/signed_in"]["observed"])
            self.assertEqual(cells["mobile/signed_in"]["reason"], "no_engines (session_not_supported)")
            self.assertFalse(cells["tablet/signed_in_unpersonalized"]["observed"])
            self.assertTrue(cells["tablet/signed_in_unpersonalized"]["reason"].startswith("http_401"))
            md = open(os.path.join(d, "case.md"), encoding="utf-8").read()
            self.assertIn("3 of 9 cells observed", md)
            self.assertIn("| observed, 7 results | observed, 0 results | observed, 0 results |", md)
            self.assertIn("2 observed cell(s) returned 0 results", md)
            self.assertIn("not observed: no_engines (session_not_supported)", md)
            self.assertIn("cannot identify its cause", md)
            saved = json.load(open(os.path.join(d, "case.json"), encoding="utf-8"))
            self.assertEqual(saved["meta"]["query"], "trail shoes")
            self.assertIn("signed_in", saved["answers"])

    def test_overlap_counts_shared_top_pages(self):
        pairs = cc.overlaps(self.ANSWERS)
        first = next(p for p in pairs if p["a"].startswith("desktop") and p["b"].startswith("mobile"))
        self.assertEqual((first["shared"], first["a_pages"], first["b_pages"]), (2, 2, 2))
        third = next(p for p in pairs if p["a"].startswith("desktop") and p["b"].startswith("tablet"))
        self.assertEqual(third["shared"], 1)


if __name__ == "__main__":
    unittest.main()
