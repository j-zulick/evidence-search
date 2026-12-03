"""Unit tests for nli_scorer verdict logic (no model download: a fake scorer stands in for the network)."""
import os, sys, unittest
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import nli_scorer as m


class Fake(m.NliScorer):
    """Entails a hypothesis iff every word of it appears in the premise; contradicts if it contains 'not'."""
    def __init__(self):
        self.model_name = "fake"; self.cfg = dict(m.DEFAULTS)
    def _probs(self, premises, hyp):
        out = []
        for p in premises:
            words = [w.strip(".,").lower() for w in hyp.split()]
            e = 0.95 if all(w in p.lower() for w in words) else 0.02
            c = 0.9 if "not" in words else 0.01
            out.append({"e": e, "c": c, "n": 1 - e - c if 1 - e - c > 0 else 0})
        return out


class T(unittest.TestCase):
    def test_sentences_and_windows(self):
        t = "One. Two is here. Three! Four?"
        self.assertEqual(m.sentences(t), ["One.", "Two is here.", "Three!", "Four?"])
        self.assertEqual(len(m.windows(t, 3)), 2)
        self.assertEqual(m.windows("Short.", 3), ["Short."])

    def test_split_claim(self):
        self.assertEqual(m.split_claim("X rose to 5 and its profit doubled last year"), ["X rose to 5", "its profit doubled last year"])
        self.assertEqual(m.split_claim("salt and pepper"), ["salt and pepper"])  # parts < 3 words: not split
        self.assertEqual(len(m.split_claim("A b c; d e f")), 2)
        # Whitespace runs are collapsed first, so newlines and repeated spaces split the same way, in linear time.
        self.assertEqual(m.split_claim("X rose to 5\n   and   its profit doubled last year"), ["X rose to 5", "its profit doubled last year"])
        self.assertEqual(m.sentences("One.\n\n  Two is here."), ["One.", "Two is here."])
        import time
        t0 = time.time(); m.split_claim("a" + " " * 50000 + "b"); m.sentences("a." + " " * 50000 + "B")
        self.assertLess(time.time() - t0, 1.0)

    def test_verdicts(self):
        s = Fake()
        p = "the bridge closed on march 3. pedestrians may use the walkway."
        self.assertEqual(s.score(p, "the bridge closed on march 3")["verdict"], "supported")
        self.assertEqual(s.score(p, "the bridge closed on march 3 and reopens in may soon")["verdict"], "partial")
        self.assertEqual(s.score(p, "the bridge did not close")["verdict"], "contradicted")
        self.assertEqual(s.score(p, "repairs cost twelve million dollars")["verdict"], "unsupported")

    def test_invalid(self):
        s = Fake()
        self.assertEqual(s.score("", "x")["error"], "invalid_arguments")
        self.assertEqual(s.score("p", None)["error"], "invalid_arguments")

    def test_long_passage_uses_best_window(self):
        s = Fake()
        filler = " ".join(f"Filler sentence {i}." for i in range(40))
        r = s.score(filler + " The key fact is here.", "the key fact is here")
        self.assertEqual(r["verdict"], "supported"); self.assertGreater(r.get("ms", 0), -1)


if __name__ == "__main__":
    unittest.main()
