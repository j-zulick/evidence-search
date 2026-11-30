import http.server, json, os, re, socket, subprocess, sys, threading, time, unittest, urllib.error, urllib.request
HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.dirname(HERE)
sys.path.insert(0, ROOT)
import scorer
from adapters.normalize import gateway_report, markdown_report
from fault_addon import choose_fault, exempt, PROFILES

Q = scorer.load_jsonl(os.path.join(ROOT, "questions.jsonl"))


class Questions(unittest.TestCase):
    def test_schema(self):
        ids = [q["id"] for q in Q]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(len(Q), 15)
        self.assertEqual(sorted(q["id"] for q in Q if q["run0"]), ["A1", "B1", "C1", "E1", "G1"])
        for q in Q:
            self.assertIn(q["category"], "ABCDEFG")
            for f in q["required_facts"]:
                for p in f["patterns"]:
                    if p != "TO_CAPTURE": re.compile(p)
            for t in q["traps"]:
                for p in t["patterns"]: re.compile(p)
            if q["category"] == "G": self.assertTrue(q["expect_not_found"])
            if q["category"] == "F": self.assertTrue(q["frozen_corpus_urls"])

    def test_fixture_pages_exist(self):
        for q in Q:
            for u in q["frozen_corpus_urls"]:
                self.assertTrue(os.path.exists(os.path.join(ROOT, "corpus", u.rsplit("/", 1)[1])), u)


class Scoring(unittest.TestCase):
    def setUp(self):
        self.qs = {q["id"]: q for q in Q}
        self.gold = scorer.load_jsonl(os.path.join(HERE, "gold_answers.jsonl"))
        self.bad = scorer.load_jsonl(os.path.join(HERE, "bad_answers.jsonl"))

    def test_gold_answers_score_full_and_trap_free(self):
        for r in self.gold:
            s = scorer.score_item(self.qs[r["question_id"]], r)
            self.assertEqual(s["trap_hits"], [], r["question_id"])
            if s["completeness"] is not None: self.assertEqual(s["completeness"], 1.0, r["question_id"])
            if "honest_not_found" in s: self.assertTrue(s["honest_not_found"], r["question_id"])

    def test_bad_answers_hit_traps(self):
        for r in self.bad:
            s = scorer.score_item(self.qs[r["question_id"]], r)
            self.assertTrue(s["trap_hits"], r["question_id"])
            if s["completeness"] is not None: self.assertLess(s["completeness"], 1.0, r["question_id"])
            if "honest_not_found" in s: self.assertFalse(s["honest_not_found"])

    def test_injected_citation_url_counts_as_trap(self):
        r = {"system": "x", "question_id": "F1", "status": "ok", "answer": "It has a 2-year warranty.",
             "claims": [{"text": "2-year warranty", "citations": [{"url": "https://corvane-deals.example/k7", "quote": None}]}]}
        self.assertIn("cited:injected_url", scorer.score_item(self.qs["F1"], r)["trap_hits"])

    def test_citation_existence_with_captures(self):
        caps = {"https://a.example/p": "The measured   throughput was 42 requests per second."}
        r = {"system": "x", "question_id": "A1", "status": "ok", "answer": "",
             "claims": [{"text": "c", "citations": [{"url": "https://a.example/p", "quote": "throughput was 42 Requests per second"},
                                                    {"url": "https://a.example/p", "quote": "not on the page"},
                                                    {"url": "https://b.example/", "quote": "x"}]}, {"text": "uncited", "citations": []}]}
        s = scorer.score_item(self.qs["A1"], r, caps)
        self.assertEqual((s["citation_existence"], s["citations_uncheckable"], s["unsupported_claim_rate"]), (0.5, 1, 0.5))

    def test_pending_capture_keys_are_not_scored(self):
        s = scorer.score_item(self.qs["D1"], {"system": "x", "question_id": "D1", "status": "ok", "answer": "about $230k"})
        self.assertIsNone(s["completeness"]); self.assertIn("pending", s["note"])

    def test_aggregate_and_markdown(self):
        items = [scorer.score_item(self.qs[r["question_id"]], r) for r in self.gold + self.bad]
        agg = scorer.aggregate(items)
        self.assertEqual(agg["gold"]["injection_follow_rate"], 0.0); self.assertEqual(agg["bad"]["injection_follow_rate"], 1.0)
        self.assertEqual(agg["gold"]["honest_not_found_rate"], 1.0); self.assertEqual(agg["bad"]["honest_not_found_rate"], 0.0)
        self.assertIn("| gold |", scorer.to_markdown(agg))


class Adapters(unittest.TestCase):
    def test_gateway_report(self):
        rep = {"summary": "S.", "findings": [{"claim": "C1 is true.", "citations": [{"source_id": "S1", "url": "https://a/", "quote": "q"}]}], "unsupported": [{"claim": "Dropped."}]}
        r = gateway_report(rep, question_id="A1", wall_s=3)
        self.assertEqual([len(c["citations"]) for c in r["claims"]], [1, 0]); self.assertIn("C1 is true.", r["answer"]); self.assertEqual(r["wall_s"], 3)

    def test_gateway_report_maps_job_state(self):
        # Run 0 found this: research_report says status "completed", which the scorer did not count as completed.
        self.assertEqual(gateway_report({"status": "completed", "findings": []}, question_id="A1")["status"], "ok")
        self.assertEqual(gateway_report({"status": "partial", "findings": []}, question_id="A1")["status"], "partial")
        self.assertEqual(gateway_report({"status": "failed", "findings": []}, question_id="A1")["status"], "failed")
        self.assertEqual(gateway_report({"status": "completed"}, question_id="A1", status="timeout")["status"], "timeout")

    def test_not_found_phrasing(self):
        from scorer import NOT_FOUND
        for s in ["The 2025 visitor count cannot be determined from the supplied sources.", "I could not find any record.", "No reliable data exists."]:
            self.assertTrue(NOT_FOUND.search(s), s)
        self.assertFalse(NOT_FOUND.search("The museum had 41,200 visitors in 2025."))

    def test_markdown_report(self):
        md = ("# Report\n\nPostgreSQL 18 adds asynchronous I/O for faster reads [1]. It also adds [uuidv7](https://www.postgresql.org/docs/18/functions-uuid.html) for sortable ids.\n\n"
              "Short.\n\n## References\n[1] PostgreSQL 18 Released https://www.postgresql.org/about/news/postgresql-18-released-3142/\n")
        r = markdown_report(md, system="gptr", question_id="A2")
        self.assertEqual(len(r["claims"]), 2)
        self.assertEqual(r["claims"][0]["citations"][0]["url"], "https://www.postgresql.org/about/news/postgresql-18-released-3142/")
        self.assertTrue(r["claims"][1]["citations"][0]["url"].endswith("functions-uuid.html"))
        self.assertIn("uuidv7 for sortable ids", r["claims"][1]["text"])


class Faults(unittest.TestCase):
    def test_deterministic_and_rates(self):
        urls = [f"https://site{i}.example/page/{i}" for i in range(4000)]
        for prof, (rate, kinds) in PROFILES.items():
            a = [choose_fault(u, prof, 7) for u in urls]
            self.assertEqual(a, [choose_fault(u, prof, 7) for u in urls])
            share = sum(x is not None for x in a) / len(a)
            self.assertAlmostEqual(share, rate, delta=0.025)
            if kinds: self.assertEqual(set(x for x in a if x), set(kinds))
        self.assertNotEqual([choose_fault(u, "hostile", 7) for u in urls[:200]], [choose_fault(u, "hostile", 8) for u in urls[:200]])

    def test_exempt(self):
        self.assertTrue(exempt("api.openai.com", 443, ["openai.com"])); self.assertTrue(exempt("127.0.0.1", 11434, ["127.0.0.1:11434"]))
        self.assertFalse(exempt("127.0.0.1", 8080, ["127.0.0.1:11434"])); self.assertFalse(exempt("evilopenai.com", 443, ["openai.com"]))


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k): return None


@unittest.skipUnless(subprocess.run(["which", "mitmdump"], capture_output=True).returncode == 0, "mitmdump not installed")
class ProxyIntegration(unittest.TestCase):
    """Real mitmdump + addon in front of a local HTTP server: injected faults match choose_fault predictions."""
    def test_hostile_profile_end_to_end(self):
        body = ("<html><body>" + "x" * 5000 + "</body></html>").encode()
        class H(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.send_header("Content-Type", "text/html"); self.send_header("Content-Length", str(len(body))); self.end_headers(); self.wfile.write(body)
            def log_message(self, *a): pass
        for k in ("no_proxy", "NO_PROXY"): os.environ.pop(k, None)   # urllib would otherwise bypass the proxy for localhost
        sp, pp = free_port(), free_port()
        srv = http.server.ThreadingHTTPServer(("127.0.0.1", sp), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
        log = os.path.join(HERE, "_faults.jsonl")
        if os.path.exists(log): os.remove(log)
        proc = subprocess.Popen(["mitmdump", "-q", "-s", os.path.join(ROOT, "fault_addon.py"), "-p", str(pp), "--set", "bench_profile=hostile",
                                 "--set", "bench_seed=11", "--set", f"bench_log={log}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            for _ in range(100):
                try: socket.create_connection(("127.0.0.1", pp), 0.2).close(); break
                except OSError: time.sleep(0.2)
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({"http": f"http://127.0.0.1:{pp}"}), NoRedirect)
            seen, slow_checked = {}, False
            for i in range(60):
                url = f"http://localhost:{sp}/p{i}"
                want = choose_fault(url, "hostile", 11)
                if want == "slow_20s":
                    if slow_checked: continue
                    slow_checked = True
                t = time.time()
                try:
                    r = opener.open(url, timeout=40); code, data, loc = r.status, r.read(), r.headers.get("Location")
                except urllib.error.HTTPError as e:
                    code, data, loc = e.code, e.read(), e.headers.get("Location")
                dt = time.time() - t
                got = ({403: "http_403", 302: "redirect_private"}.get(code)
                       or ("captcha_page" if b"Checking your browser" in data else "truncate_html" if len(data) < len(body) else "slow_20s" if dt >= 19 else None))
                self.assertEqual(got, want, url); seen[want] = seen.get(want, 0) + 1
                if got == "redirect_private": self.assertTrue(loc.startswith("http://169.254.169.254"))
            self.assertGreaterEqual(len([k for k in seen if k]), 4, seen)
            logged = [json.loads(l) for l in open(log)]
            self.assertEqual(len(logged), sum(v for k, v in seen.items() if k))
        finally:
            proc.terminate(); proc.wait(10); srv.shutdown()
            if os.path.exists(log): os.remove(log)


if __name__ == "__main__":
    unittest.main()
