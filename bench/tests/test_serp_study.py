"""serp_study: synthetic gateway answers only."""
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import serp_study as ss  # noqa: E402

CAPTURE = {"status": "ok",
           "captured": [{"condition": "desktop/signed_out", "status": "ok"}, {"condition": "mobile/signed_out", "status": "ok"},
                        {"condition": "tablet/signed_out", "status": "no_results"}],
           "conditions": [{"condition": "desktop/signed_out/any/en"}, {"condition": "mobile/signed_out/any/en"}, {"condition": "tablet/signed_out/any/en"}],
           "pages": [{"url": "https://www.cars.example.com/a", "ranks": [1, 2, None]},
                     {"url": "https://dealer.example.net/used", "ranks": [2, 1, None]},
                     {"url": "https://www.ford.com/trucks/f150/", "ranks": [3, None, None]},
                     {"url": "https://www.reddit.com/r/f150/x", "ranks": [None, 3, None]}]}
SIGNED_IN = {"status": "no_engines", "captured": [{"condition": "desktop/signed_in", "status": "no_engines", "left_out": {"google": "session_not_supported"}}]}
OPEN = {"results": [{"url": "https://dealer.example.net/used", "ranks": {"bing": 1, "brave": 2}}, {"url": "https://www.edmunds.com/f150", "ranks": {"bing": 2}}]}
FEATURES = {"status": "ok", "provider": "browser", "ai_overview": {"text": "x", "references": [{"url": "https://www.ford.com/a"}, {"url": "https://www.kbb.com/b"}]},
            "people_also_ask": [{"q": "?"}]}


class SerpStudy(unittest.TestCase):
    def test_categories(self):
        self.assertEqual(ss.category_of("https://www.ford.com/trucks/"), "manufacturer")
        self.assertEqual(ss.category_of("https://www.edmunds.com/inventory/srp.html"), "marketplace")
        self.assertEqual(ss.category_of("https://www.edmunds.com/ford/f-150/"), "reviews_and_pricing")
        self.assertEqual(ss.category_of("https://www.nhtsa.gov/recalls"), "government")
        self.assertEqual(ss.category_of("https://www.anyford-dealer.example/"), "other")

    def test_summary(self):
        s = ss.summarize({"query": "q", "intent": "transactional", "capture": CAPTURE, "signed_in": SIGNED_IN, "open": OPEN,
                          "features": {"desktop": FEATURES, "mobile": {"status": "rate_limited", "error": True}}})
        self.assertEqual(s["google_top_domains"]["desktop"], ["cars.example.com", "dealer.example.net", "ford.com"])
        self.assertEqual(s["google_top_domains"]["tablet"], [])
        p = s["device_pairs"]["desktop/mobile"]
        self.assertEqual((p["shared"], p["jaccard"]), (2, 0.5))
        self.assertEqual(p["moves"][0][1:], (1, 2))
        self.assertFalse(s["cells"]["desktop/signed_in"]["observed"])
        self.assertIn("session_not_supported", s["cells"]["desktop/signed_in"]["reason"])
        self.assertTrue(s["cells"]["tablet/signed_out"]["observed"])
        self.assertEqual(s["open_vs_google_desktop"]["bing"]["shared"], 1)
        self.assertEqual(s["features"]["desktop"]["ai_overview_cited_domains"], ["ford.com", "kbb.com"])
        self.assertEqual(s["features"]["desktop"]["blocks"], ["people_also_ask"])
        self.assertEqual(s["features"]["mobile"]["status"], "rate_limited")

    def test_gateway_shapes(self):
        """The live answers: search results carry other_ranks; features carry snapshots with present{}."""
        search = {"results": [{"url": "https://www.autotrader.example/fl", "other_ranks": {"bing": 1}, "found_by": ["bing"]}]}
        self.assertEqual(ss.open_engine_lists(search), {"bing": ["https://www.autotrader.example/fl"]})
        feat = {"status": "ok", "provider": "browser", "snapshots": [{"coverage": "presence_only", "ai_overview": None,
                "present": {"ai_overview": False, "people_also_ask": True, "local_pack": True, "ads": False}}]}
        f = ss.feature_summary(feat)
        self.assertEqual((f["ai_overview"], f["blocks"], f["coverage"]), (False, ["local_pack", "people_also_ask"], "presence_only"))

    def test_run_writes_files_without_titles(self):
        answers = {"capture": CAPTURE, "signed_in": SIGNED_IN}
        def fake(gw, tok, tool, args, timeout=300):
            if tool == "search":
                return OPEN
            if args.get("action") == "features":
                return FEATURES
            return answers["signed_in"] if "signed_in" in args["sessions"] else answers["capture"]
        with tempfile.TemporaryDirectory() as d:
            rows = ss.run("http://gw", "t", [("transactional", "q one")], d, "test", caller=fake, sleep=lambda s: None)
            md = open(os.path.join(d, "study.md"), encoding="utf-8").read()
            self.assertEqual(len(rows), 1)
            self.assertIn("## q one  (transactional)", md)
            self.assertIn("desktop/mobile: 2 of the top pages shared", md)
            self.assertIn("AI Overview yes (cites ford.com, kbb.com)", md.replace("(parsed): ", ""))
            self.assertTrue(os.path.exists(os.path.join(d, "study.json")))
            self.assertEqual(len(ss.resummarize(d)), 1)

    def test_read_queries(self):
        with tempfile.NamedTemporaryFile("w", suffix=".txt", delete=False) as f:
            f.write("# comment\ntransactional | used truck for sale\nplain query\n")
        try:
            self.assertEqual(ss.read_queries(f.name), [("transactional", "used truck for sale"), (None, "plain query")])
        finally:
            os.unlink(f.name)


if __name__ == "__main__":
    unittest.main()
