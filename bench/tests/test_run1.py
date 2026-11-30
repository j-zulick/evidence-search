import csv, io, json, os, sys, tempfile, threading, unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE); sys.path.insert(0, os.path.join(HERE, "adapters"))
import captures, judge, hand_grades, scorer, normalize  # noqa: E402

QS = [json.loads(l) for l in open(os.path.join(HERE, "questions.jsonl")) if l.strip()]
Q = {q["id"]: q for q in QS}
A1 = Q["A1"]


def rec(system, repeat, answer, url="https://peps.python.org/pep-0779/", quote="free-threaded build"):
    return {"system": system, "question_id": "A1", "repeat": repeat, "status": "ok", "answer": answer,
            "claims": [{"text": answer, "citations": [{"url": url, "quote": quote}]}]}


class Captures(unittest.TestCase):
    def test_visible_text_drops_scripts_and_markup(self):
        t = captures.visible_text("<html><script>evil()</script><style>x{}</style><p>Hello &amp; welcome</p><!-- c --><div>Two</div></html>")
        self.assertEqual(t, "Hello & welcome\nTwo")

    def test_refuses_private_and_non_http_targets(self):
        fake = lambda h, p: [(0, 0, 0, "", ("10.0.0.5", p))]
        self.assertFalse(captures.public_target("http://internal.example/", resolve=fake))
        self.assertFalse(captures.public_target("file:///etc/passwd"))
        self.assertFalse(captures.public_target("http://user:pw@example.com/"))
        self.assertTrue(captures.public_target("https://example.com/", resolve=lambda h, p: [(0, 0, 0, "", ("93.184.215.14", p))]))

    def test_freezes_each_cited_url_once_and_resumes(self):
        with tempfile.TemporaryDirectory() as d:
            rp = os.path.join(d, "r.jsonl")
            with open(rp, "w") as f:
                for r in (rec("ours", 1, "x"), rec("other", 1, "y"), rec("other", 1, "z", url="https://docs.python.org/3/x")):
                    f.write(json.dumps(r) + "\n")
            calls = []
            fake = lambda u: (calls.append(u), ("TEXT " + u, {"status": "ok"}))[1]
            out = os.path.join(d, "caps.json")
            captures.main(["--results", rp, "--out", out, "--pause", "0"], fetcher=fake)
            self.assertEqual(len(calls), 2, "one fetch per distinct URL")
            captures.main(["--results", rp, "--out", out, "--pause", "0", "--resume"], fetcher=fake)
            self.assertEqual(len(calls), 2, "resume keeps frozen pages")
            self.assertTrue(json.load(open(os.path.join(d, "caps.meta.json")))["https://peps.python.org/pep-0779/"]["fetched_at"])

    def test_fetch_against_a_local_server_with_guard_bypassed(self):
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200); self.send_header("content-type", "text/html; charset=utf-8"); self.end_headers()
                self.wfile.write(b"<p>PEP 779 free-threaded build</p>")
            def log_message(self, *a): pass
        srv = HTTPServer(("127.0.0.1", 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            text, meta = captures.fetch(f"http://127.0.0.1:{srv.server_port}/", guard=lambda u: True)
            self.assertEqual(text, "PEP 779 free-threaded build"); self.assertEqual(meta["status"], "ok"); self.assertEqual(len(meta["sha256"]), 64)
            self.assertEqual(captures.fetch(f"http://127.0.0.1:{srv.server_port}/")[1]["reason"], "not_public_http", "real guard refuses loopback")
        finally:
            srv.shutdown()


class FakeLLM:
    def __init__(self): self.n = 0
    def __call__(self, payload):
        self.n += 1
        p = payload["messages"][0]["content"]
        if p.startswith("You are grading whether"):
            v = "supported" if "free-threaded" in p.split("SOURCE TEXT")[1] else "unsupported"
            return {"choices": [{"message": {"content": json.dumps({"verdict": v, "reason": "fake"})}}]}
        ans = p.split("ANSWER:\n", 1)[1]
        return {"choices": [{"message": {"content": "```json\n" + json.dumps({"facts": {"ver": "3.14" in ans, "pep": "779" in ans, "optional": "optional" in ans}}) + "\n```"}}]}


class Judge(unittest.TestCase):
    def test_blind_support_and_completeness_with_cache(self):
        caps = {"https://peps.python.org/pep-0779/": "PEP 779: the free-threaded build is officially supported but optional.", "https://bad.example/": "Unrelated text."}
        recs = [rec("ours", 1, "Python 3.14 under PEP 779; optional."), rec("other", 1, "Python 3.13.", url="https://bad.example/"), rec("other", 2, "Python 3.13.", url="https://nocap.example/")]
        with tempfile.TemporaryDirectory() as d:
            llm = FakeLLM()
            j = judge.Judge("http://x", "m", "k", cache_path=os.path.join(d, "c.json"), post=llm)
            items = judge.judge_records(Q, recs, caps, j); j.save()
            agg = judge.summarise(items)
            self.assertEqual(agg["ours"]["judge_completeness"], 1.0)
            self.assertEqual(agg["ours"]["citation_support"], 1.0)
            self.assertEqual(agg["other"]["citation_support"], 0.0)
            self.assertEqual(agg["other"]["no_capture"], 1)
            for it in items:
                for c in it["claims"]:
                    self.assertNotIn("ours", json.dumps(c))
            n = llm.n
            j2 = judge.Judge("http://x", "m", "k", cache_path=os.path.join(d, "c.json"), post=llm)
            judge.judge_records(Q, recs, caps, j2)
            self.assertEqual(llm.n, n, "cached verdicts cost nothing")
            self.assertIn("| ours |", judge.to_markdown(agg))

    def test_bad_judge_output_is_recorded_not_fatal(self):
        j = judge.Judge("http://x", "m", "k", post=lambda p: {"choices": [{"message": {"content": "no json here"}}]})
        self.assertEqual(j.support("c", "q", "src")["verdict"], "judge_error")
        j2 = judge.Judge("http://x", "m", "k", post=lambda p: (_ for _ in ()).throw(OSError("down")))
        self.assertEqual(j2.support("c", "q", "src")["verdict"], "judge_error")

    def test_window_centres_on_the_quote(self):
        text = "a" * 10000 + "NEEDLE here" + "b" * 10000
        w = judge.window(text, "NEEDLE here", size=600)
        self.assertIn("NEEDLE", w); self.assertLessEqual(len(w), 600)


class HandGrades(unittest.TestCase):
    def judged(self):
        items = []
        for s in ("ours", "other"):
            for k in range(10):
                items.append({"system": s, "question_id": "A1", "repeat": k + 1, "claims": [{"claim_index": 0, "url": f"https://e.org/{s}{k}", "verdict": "supported" if k % 2 else "unsupported"}]})
        return items

    def test_sample_is_balanced_and_blind(self):
        picked = hand_grades.sample(self.judged(), 8, seed=1)
        self.assertEqual(len(picked), 8)
        self.assertEqual(sum(p["system"] == "ours" for p in picked), 4)
        with tempfile.TemporaryDirectory() as d:
            jp = os.path.join(d, "j.jsonl"); open(jp, "w").write("\n".join(json.dumps(i) for i in self.judged()))
            out = os.path.join(d, "s.csv")
            hand_grades.main(["sample", "--judged", jp, "--n", "8", "--out", out])
            header = open(out).readline()
            self.assertNotIn("system", header); self.assertNotIn("judge", header)

    def test_kappa(self):
        self.assertEqual(hand_grades.kappa([("supported", "supported"), ("unsupported", "unsupported")]), (1.0, 1.0))
        po, k = hand_grades.kappa([("supported", "unsupported"), ("unsupported", "supported")])
        self.assertEqual(po, 0.0); self.assertLess(k, 0)
        self.assertEqual(hand_grades.kappa([]), (None, None))

    def test_agree_round_trip(self):
        with tempfile.TemporaryDirectory() as d:
            jp = os.path.join(d, "j.jsonl"); open(jp, "w").write("\n".join(json.dumps(i) for i in self.judged()))
            out = os.path.join(d, "s.csv"); hand_grades.main(["sample", "--judged", jp, "--n", "6", "--out", out])
            rows = list(csv.DictReader(open(out)))
            by = {r["id"]: r for r in hand_grades.rows(self.judged())}
            for r in rows: r["hand_verdict"] = by[r["id"]]["judge"]
            with open(out, "w", newline="") as f:
                w = csv.DictWriter(f, fieldnames=rows[0].keys()); w.writeheader(); w.writerows(rows)
            buf = io.StringIO(); old = sys.stdout; sys.stdout = buf
            try: hand_grades.main(["agree", "--judged", jp, "--grades", out, "--md", os.path.join(d, "a.md")])
            finally: sys.stdout = old
            res = json.loads(buf.getvalue())
            self.assertEqual(res["graded"], 6); self.assertEqual(res["agreement"], 1.0)


class RepeatsAndAdapter(unittest.TestCase):
    def test_repeat_stability(self):
        items = [scorer.score_item(A1, rec("ours", r, a)) for r, a in ((1, "Python 3.14, PEP 779, optional"), (2, "Python 3.14"), (3, "Python 3.14, PEP 779, optional"))]
        agg = scorer.aggregate(items)["ours"]
        self.assertEqual(agg["repeats"], 3)
        self.assertGreater(agg["completeness_sd"], 0)
        self.assertEqual(agg["flaky_completion_share"], 0.0)
        single = scorer.aggregate([items[0]])["ours"]
        self.assertIsNone(single["completeness_sd"])

    def test_normalize_cli_reads_named_reports(self):
        with tempfile.TemporaryDirectory() as d:
            open(os.path.join(d, "A1-r1.md"), "w").write("Python 3.14 ([PEP 779](https://peps.python.org/pep-0779/)).")
            open(os.path.join(d, "A1-r2.md"), "w").write("")
            open(os.path.join(d, "notes.txt"), "w").write("ignored")
            out = os.path.join(d, "r.jsonl")
            normalize.main(["--system", "gptr", "--dir", d, "--out", out])
            recs = [json.loads(l) for l in open(out)]
            self.assertEqual([(r["repeat"], r["status"]) for r in recs], [(1, "ok"), (2, "empty")])
            self.assertEqual(recs[0]["system"], "gptr")


if __name__ == "__main__":
    unittest.main()
