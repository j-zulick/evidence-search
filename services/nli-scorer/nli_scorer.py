"""D5 - semantic support scoring for verify_citation (CPU NLI cross-encoder).

Verdicts: supported | partial | unsupported | contradicted, plus `needs_llm`
for borderline cases (the local-LLM tie-break step of the verifier).

Usage as a library:
    s = NliScorer("cross-encoder/nli-deberta-v3-small")
    s.score(passage, claim) -> dict

Usage as a service (stdlib HTTP, no framework):
    python nli_scorer.py serve --model MODEL --port 8795
    POST /score {"passage": "...", "claim": "..."}  -> JSON verdict
    GET  /healthz
"""
from __future__ import annotations

import json
import os
import re
import sys
import time

DEFAULTS = {
    "t_entail": 0.50,      # max-window entailment needed for "supported"
    "t_contra": 0.50,      # max-window contradiction needed for "contradicted"
    "borderline": (0.30, 0.70),
    "window_sentences": 3,
    "max_passage_chars": 20000,
    "max_claim_chars": 1000,
}

_SENT = re.compile(r"(?<=[.!?]) (?=[A-Z0-9\"'(])")
# Split compound claims into clauses on generic conjunction boundaries (no word lists: those overfit fixtures).
# Both patterns run on text whose whitespace is already collapsed to single spaces (_squash), so they never
# backtrack over long whitespace runs.
_SPLIT = re.compile(r"; |, and | and (?:also )?|, but | but ", re.I)


def _squash(text: str) -> str:
    return " ".join(text.split())


def sentences(text: str) -> list[str]:
    text = _squash(text)
    parts = [p.strip() for p in _SENT.split(text) if p.strip()]
    return parts or [text]


def windows(text: str, size: int) -> list[str]:
    s = sentences(text)
    if len(s) <= size:
        return [" ".join(s)]
    return [" ".join(s[i:i + size]) for i in range(0, len(s) - size + 1)]


def split_claim(claim: str) -> list[str]:
    claim = _squash(claim)
    parts = [p.strip(" .") for p in _SPLIT.split(claim) if p and p.strip(" .")]
    parts = [p for p in parts if len(p.split()) >= 3]
    return parts if len(parts) > 1 else [claim.strip()]


class NliScorer:
    def __init__(self, model_name: str, threads: int = 2, **cfg):
        import torch
        from transformers import AutoModelForSequenceClassification, AutoTokenizer

        torch.set_num_threads(threads)
        self.torch = torch
        self.model_name = model_name
        self.tok = AutoTokenizer.from_pretrained(model_name)
        self.model = AutoModelForSequenceClassification.from_pretrained(model_name).eval()
        self.cfg = {**DEFAULTS, **cfg}
        id2label = {int(k): v.lower() for k, v in self.model.config.id2label.items()}
        self.idx = {}
        for i, lab in id2label.items():
            if lab.startswith("entail"):
                self.idx["e"] = i
            elif lab.startswith("contra"):
                self.idx["c"] = i
            elif lab.startswith("neutral") or lab.startswith("not"):
                self.idx["n"] = i
        if set(self.idx) != {"e", "c", "n"}:
            raise ValueError(f"unexpected labels {id2label}")

    def _probs(self, premises: list[str], hyp: str) -> list[dict]:
        enc = self.tok(premises, [hyp] * len(premises), truncation="only_first",
                       max_length=512, padding=True, return_tensors="pt")
        with self.torch.no_grad():
            p = self.torch.softmax(self.model(**enc).logits, dim=-1).tolist()
        return [{k: row[i] for k, i in self.idx.items()} for row in p]

    def _nli(self, passage: str, hyp: str) -> dict:
        ws = windows(passage, self.cfg["window_sentences"])
        rows = self._probs(ws, hyp)
        best_e = max(range(len(rows)), key=lambda i: rows[i]["e"])
        best_c = max(range(len(rows)), key=lambda i: rows[i]["c"])
        return {"entail": rows[best_e]["e"], "contradict": rows[best_c]["c"],
                "entail_window": best_e, "contradict_window": best_c,
                "windows": len(ws)}

    def score(self, passage: str, claim: str) -> dict:
        t0 = time.perf_counter()
        if not isinstance(passage, str) or not isinstance(claim, str) or not passage.strip() or not claim.strip():
            return {"error": "invalid_arguments"}
        passage = passage[: self.cfg["max_passage_chars"]]
        claim = claim[: self.cfg["max_claim_chars"]]
        full = self._nli(passage, claim)
        parts = split_claim(claim)
        part_scores = [self._nli(passage, p) for p in parts] if len(parts) > 1 else []
        te, tc = self.cfg["t_entail"], self.cfg["t_contra"]
        e, c = full["entail"], full["contradict"]
        if c >= tc and c > e:
            verdict = "contradicted"
        elif e >= te:
            verdict = "supported"   # the whole claim is entailed, so every part is
        elif part_scores and any(ps["entail"] >= te for ps in part_scores):
            verdict = "partial"
        else:
            verdict = "unsupported"
        lo, hi = self.cfg["borderline"]
        needs_llm = (lo <= max(e, c) <= hi) or (verdict == "partial" and any(lo <= ps["entail"] <= hi for ps in part_scores))
        return {
            "verdict": verdict,
            "entail": round(e, 4),
            "contradict": round(c, 4),
            "parts": [{"text": p, "entail": round(s["entail"], 4), "contradict": round(s["contradict"], 4)}
                      for p, s in zip(parts, part_scores)],
            "needs_llm": bool(needs_llm),
            "model": self.model_name,
            "ms": round((time.perf_counter() - t0) * 1000, 1),
        }


def serve(model: str, port: int, host: str = "127.0.0.1"):
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    import threading

    scorer = NliScorer(model)
    lock = threading.Lock()  # one inference at a time; bounded CPU

    class H(BaseHTTPRequestHandler):
        def _send(self, code, obj):
            body = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def do_GET(self):
            if self.path == "/healthz":
                return self._send(200, {"ok": True, "model": model})
            self._send(404, {"error": "not_found"})

        def do_POST(self):
            if self.path != "/score":
                return self._send(404, {"error": "not_found"})
            if self.headers.get("content-type", "").split(";")[0].strip() != "application/json":
                return self._send(415, {"error": "unsupported_media_type"})
            n = int(self.headers.get("content-length") or 0)
            if n <= 0 or n > 64_000:
                return self._send(413, {"error": "too_large"})
            try:
                req = json.loads(self.rfile.read(n))
                assert isinstance(req, dict)
            except Exception:
                return self._send(400, {"error": "bad_json"})
            with lock:
                out = scorer.score(req.get("passage"), req.get("claim"))
            self._send(400 if "error" in out else 200, out)

        def log_message(self, *a):  # no page text in logs (E2)
            pass

    print(f"nli-scorer listening on {host}:{port} model={model}", flush=True)
    ThreadingHTTPServer((host, port), H).serve_forever()


if __name__ == "__main__":
    import argparse
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--model", default=os.environ.get("NLI_MODEL", "MoritzLaurer/DeBERTa-v3-base-mnli-fever-anli"))
    s.add_argument("--port", type=int, default=8795)
    s.add_argument("--host", default="127.0.0.1")
    a = ap.parse_args()
    if a.cmd == "serve":
        serve(a.model, a.port, a.host)
