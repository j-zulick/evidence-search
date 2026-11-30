"""LLM judge for Run 1: per-claim citation support and per-answer completeness, on frozen captures.

    python judge.py --questions questions.jsonl --results results/*.jsonl --captures captures.json \\
        --base-url https://openrouter.ai/api/v1 --model <judge model> --out judged.jsonl [--md judge.md]

Reads the API key from JUDGE_API_KEY (never from the command line, never written to output). Any OpenAI-compatible
chat endpoint works. Each verdict is cached by the SHA-256 of its exact prompt in <out>.cache.json, so re-runs and
repeats cost nothing and give the same verdict. The judge sees only the claim, the quoted passage and the frozen page
text, never which system produced it (blind). Verdicts: supported / partial / unsupported / no_capture.
"""
from __future__ import annotations

import argparse, hashlib, json, os, re, sys, urllib.request
from collections import defaultdict

SUPPORT_PROMPT = """You are grading whether a source supports a claim. Answer with JSON only:
{{"verdict": "supported" | "partial" | "unsupported", "reason": "<one sentence>"}}
"supported": the source text states the claim. "partial": it supports part of it. "unsupported": it does not, or contradicts it.
Judge only from the source text below, not from your own knowledge.

CLAIM: {claim}
QUOTED PASSAGE (as cited): {quote}
SOURCE TEXT (frozen capture, may be truncated):
{source}"""

COMPLETE_PROMPT = """You are grading an answer against a fixed answer key. Answer with JSON only:
{{"facts": {{"<fact id>": true | false, ...}}, "reason": "<one sentence>"}}
A fact counts only if the answer states it clearly (wording may differ). Do not use your own knowledge.

QUESTION: {question}
ANSWER KEY: {key}
ANSWER:
{answer}"""

VERDICTS = ("supported", "partial", "unsupported")


def window(text: str, quote: str, size=6000) -> str:
    """The part of the capture around the quote (or its start), so long pages fit the judge's context."""
    if not text:
        return ""
    i = text.lower().find((quote or "")[:80].lower()) if quote else -1
    start = max(0, i - size // 3) if i >= 0 else 0
    return text[start:start + size]


def parse_json(s: str) -> dict | None:
    m = re.search(r"\{.*\}", s or "", re.S)
    if not m:
        return None
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError:
        return None


class Judge:
    def __init__(self, base_url, model, api_key, cache_path=None, post=None):
        self.base_url, self.model, self.api_key, self.cache_path = base_url.rstrip("/"), model, api_key, cache_path
        self.cache = json.load(open(cache_path, encoding="utf-8")) if cache_path and os.path.exists(cache_path) else {}
        self.post = post or self._post
        self.calls = 0

    def _post(self, payload):
        req = urllib.request.Request(self.base_url + "/chat/completions", data=json.dumps(payload).encode(),
                                     headers={"Content-Type": "application/json", "Authorization": "Bearer " + self.api_key})
        with urllib.request.urlopen(req, timeout=120) as r:
            return json.loads(r.read())

    def ask(self, prompt: str) -> dict | None:
        key = hashlib.sha256((self.model + "\n" + prompt).encode()).hexdigest()
        if key in self.cache:
            return self.cache[key]
        try:
            res = self.post({"model": self.model, "messages": [{"role": "user", "content": prompt}], "max_completion_tokens": 400})
            self.calls += 1
            out = parse_json(res["choices"][0]["message"]["content"])
        except Exception:  # noqa: BLE001 - a failed call is recorded, not fatal
            out = None
        if out is not None:
            self.cache[key] = out
        return out

    def save(self):
        if self.cache_path:
            json.dump(self.cache, open(self.cache_path, "w", encoding="utf-8"), indent=0)

    def support(self, claim, quote, source):
        if not source:
            return {"verdict": "no_capture"}
        r = self.ask(SUPPORT_PROMPT.format(claim=claim, quote=quote or "(none)", source=window(source, quote)))
        v = (r or {}).get("verdict")
        return {"verdict": v if v in VERDICTS else "judge_error", "reason": (r or {}).get("reason", "")[:300]}

    def completeness(self, q, answer):
        facts = [f for f in q.get("required_facts", []) if any(p != "TO_CAPTURE" for p in f["patterns"])]
        if not facts:
            return None
        key = "; ".join(f"{f['id']}: {f['text']}" for f in facts)
        r = self.ask(COMPLETE_PROMPT.format(question=q["question"], key=key, answer=(answer or "")[:8000]))
        got = (r or {}).get("facts") or {}
        hit = [f["id"] for f in facts if got.get(f["id"]) is True]
        return {"completeness": round(len(hit) / len(facts), 3), "facts_found": hit, "error": r is None}


def judge_records(questions, records, captures, judge):
    out = []
    for r in records:
        q = questions.get(r.get("question_id"))
        if not q:
            continue
        item = {"system": r["system"], "question_id": q["id"], "repeat": r.get("repeat", 1), "claims": []}
        c = judge.completeness(q, (r.get("answer") or "") + "\n" + " ".join(x.get("text", "") for x in r.get("claims") or []))
        if c:
            item.update({"judge_completeness": c["completeness"], "judge_facts_found": c["facts_found"], "judge_completeness_error": c["error"]})
        for ci, claim in enumerate(r.get("claims") or []):
            for cit in claim.get("citations") or [{}]:
                url = cit.get("url")
                v = judge.support(claim.get("text", ""), cit.get("quote"), captures.get(url) if url else None) if url else {"verdict": "uncited"}
                item["claims"].append({"claim_index": ci, "url": url, **v})
        out.append(item)
    return out


def summarise(items):
    by = defaultdict(list)
    for it in items:
        by[it["system"]].append(it)
    agg = {}
    for s, its in sorted(by.items()):
        vs = [c["verdict"] for it in its for c in it["claims"]]
        graded = [v for v in vs if v in VERDICTS]
        comp = [it["judge_completeness"] for it in its if it.get("judge_completeness") is not None]
        agg[s] = {
            "items": len(its),
            "judge_completeness": round(sum(comp) / len(comp), 3) if comp else None,
            "citation_support": round(sum(1 for v in graded if v == "supported") / len(graded), 3) if graded else None,
            "citation_support_incl_partial": round(sum(1 for v in graded if v != "unsupported") / len(graded), 3) if graded else None,
            "graded_citations": len(graded),
            "no_capture": vs.count("no_capture"),
            "uncited_claims": vs.count("uncited"),
        }
    return agg


def to_markdown(agg):
    cols = ["judge_completeness", "citation_support", "citation_support_incl_partial", "graded_citations", "no_capture", "uncited_claims"]
    lines = ["| system | items | " + " | ".join(cols) + " |", "|---|---|" + "---|" * len(cols)]
    for s, a in agg.items():
        lines.append(f"| {s} | {a['items']} | " + " | ".join("—" if a[c] is None else str(a[c]) for c in cols) + " |")
    return "\n".join(lines) + "\n\nLLM judge on frozen captures, blind to system. Hand grades on a sample are reported beside it.\n"


def load_jsonl(p):
    with open(p, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def main(argv=None, post=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--questions", required=True)
    ap.add_argument("--results", nargs="+", required=True)
    ap.add_argument("--captures", required=True)
    ap.add_argument("--base-url", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--md")
    a = ap.parse_args(argv)
    key = os.environ.get("JUDGE_API_KEY")
    if not key and post is None:
        sys.exit("judge: set JUDGE_API_KEY")
    qs = {q["id"]: q for q in load_jsonl(a.questions)}
    recs = [r for p in a.results for r in load_jsonl(p)]
    caps = json.load(open(a.captures, encoding="utf-8"))
    j = Judge(a.base_url, a.model, key or "", cache_path=a.out + ".cache.json", post=post)
    items = judge_records(qs, recs, caps, j)
    j.save()
    with open(a.out, "w", encoding="utf-8") as f:
        for it in items:
            f.write(json.dumps(it) + "\n")
    agg = summarise(items)
    if a.md:
        open(a.md, "w", encoding="utf-8").write(to_markdown(agg))
    json.dump({"aggregate": agg, "judge_model": a.model, "api_calls": j.calls}, sys.stdout, indent=1)
    print()


if __name__ == "__main__":
    main()
