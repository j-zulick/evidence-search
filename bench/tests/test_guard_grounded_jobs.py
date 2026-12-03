"""Tests for the guard and grounded ops jobs: a stub gateway, synthetic data only."""
import json
import os
import sys
import tempfile
import unittest

HERE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, HERE)
import ops_jobs  # noqa: E402

STATUS = {"status": "ok", "version": "9.9.9", "pagevet": {"enabled": True, "required": True, "policy": "high"},
          "google_grounded": {"enabled": True, "daily_query_cap": 20, "queries_used_today": 0}, "answer_engines": {"openrouter": {"enabled": True, "daily_usd_cap": 1, "spent_usd_today": 0}}}
REPORT = {"job_id": "j1", "stop_reason": "done", "findings": [],
          "sources": [{"source_id": "S1", "url": "https://a.example/", "guard": {"status": "ok", "allowed": True, "findings": 0}},
                      {"source_id": "S2", "url": "https://b.example/", "guard": {"status": "ok", "allowed": True, "findings": 2}},
                      {"source_id": "S3", "url": "https://c.example/"}]}


class Stub:
    def __init__(self, out):
        self.out, self.calls = out, []

    def call(self, tool, args, timeout=120):
        self.calls.append((tool, args))
        if tool in ("status", "research_status"):
            return STATUS
        if tool == "research":
            return {"job_id": "j1", "status": "completed", "report_sha256": "x"}
        if tool == "export":
            return {"status": "ok", "content": json.dumps({"report": REPORT})}
        if tool == "grounded_answer":
            return {"status": "ok", "answer": "synthetic answer text", "sources": [{"uri": "https://a.example/"}], "supports": [{}, {}],
                    "search_suggestions_html": "<div>s</div>", "grounded": True, "queries_used": 1, "budget": {"queries_used_today": 1, "daily_query_cap": 20}}
        return {"status": "error"}

    def save(self, fname, obj):
        with open(os.path.join(self.out, fname), "w") as f:
            json.dump(obj, f)


class GuardJobs(unittest.TestCase):
    def test_guard_counts_records_and_keeps_no_text(self):
        with tempfile.TemporaryDirectory() as d:
            j = Stub(d)
            r = ops_jobs.job_guard(j)
            self.assertEqual(r["pagevet"], {"enabled": True, "required": True, "policy": "high"})
            self.assertEqual(r["sources"], 3)
            self.assertEqual(r["guard_counts"], {"ok": 2, "none": 1})
            self.assertEqual(r["answer_engines_budget"], 1)
            self.assertEqual([c[0] for c in j.calls], ["research_status", "research", "export"])

    def test_grounded_reports_counts_never_the_answer(self):
        with tempfile.TemporaryDirectory() as d:
            j = Stub(d)
            r = ops_jobs.job_grounded(j)
            self.assertEqual((r["status"], r["answer_chars"], r["sources"], r["supports"], r["search_suggestions"]), ("ok", 21, 1, 2, True))
            self.assertNotIn("synthetic answer text", json.dumps(r))
            self.assertEqual(os.listdir(d), [])


if __name__ == "__main__":
    unittest.main()


class GscJob(unittest.TestCase):
    def test_gsc_checks_the_sample_totals_and_fails_on_a_miss(self):
        calls = []

        class J:
            out = tempfile.mkdtemp()

            def call(self, tool, args, timeout=120):
                calls.append((tool, args.get("action")))
                if args.get("action") == "keywords":
                    return {"status": "ok", "provider": "bing_ai_performance", "queries": 4, "set_queries": [{"query": "ford f-150 trim levels explained"}]}
                if "ai_content" in args:
                    return {"status": "ok", "top": [{"page": "https://dealer.example/guides/original-paint", "ai_to_web_impressions": 0.599},
                                                    {"page": "https://dealer.example/inventory/f-150/certified", "ai_to_web_impressions": 0.039}]}
                if args["content"].startswith("Top pages,Impressions"):
                    return {"status": "ok", "impressions": 11150, "rows": 7, "measures": "impressions in AI Overviews + AI Mode combined (x)"}
                return {"status": "ok", "export": "performance", "queries": [{}] * 14}

            def save(self, fname, obj):
                pass
        r = ops_jobs.job_gsc(J())
        self.assertEqual(r["status"], "ok")
        self.assertTrue(all(r["checks"].values()))
        self.assertEqual([c[1] for c in calls], ["search_console"] * 3 + ["keywords"])

        class Miss(J):
            def call(self, tool, args, timeout=120):
                return {"status": "invalid_arguments", "error": True, "reason": "unknown action"}
        with self.assertRaises(RuntimeError):
            ops_jobs.job_gsc(Miss())
