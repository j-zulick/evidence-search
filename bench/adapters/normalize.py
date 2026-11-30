"""Adapters: turn each system's raw output into the scorer's normalized record.

gateway_report(report, ...)  - our research_report JSON (findings[].claim + citations[].{url, quote}; dropped claims kept as uncited)
markdown_report(text, ...)   - GPT Researcher / Open Deep Research / dzhng deep-research / STORM style markdown:
                               sentences are claims; inline links [t](url), bare URLs and numbered refs [1] -> citations.
                               These systems do not give exact quotes, so citation `quote` is None (existence is then
                               checked by the NLI/LLM pass against the captured page, not by the deterministic scorer).
"""
from __future__ import annotations

import re

_SENT = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(\[])")
_INLINE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")
_BARE = re.compile(r"(?<![(\[])\bhttps?://[^\s)\]>\"']+")
_REF = re.compile(r"\[(\d{1,3})\]")
_REFDEF = re.compile(r"^\s*(?:\[(\d{1,3})\]|(\d{1,3})\.)\s*(?:.*?)(https?://\S+)", re.M)


def gateway_report(report: dict, *, system="ours", question_id, repeat=1, status="ok", **meta) -> dict:
    # research_report carries the job state ("completed", "partial", "failed", ...); map it to the scorer's vocabulary.
    state = report.get("status")
    if status == "ok" and state is not None:
        status = {"completed": "ok", "ok": "ok", "partial": "partial"}.get(state, state)
    claims = []
    for f in report.get("findings", []) or []:
        claims.append({"text": f.get("claim", ""), "citations": [{"url": c.get("url"), "quote": c.get("quote")} for c in f.get("citations", []) or []]})
    for u in report.get("unsupported", []) or []:
        claims.append({"text": u.get("claim", ""), "citations": []})
    answer = "\n".join(filter(None, [report.get("summary") or "", *[c["text"] for c in claims],
                                     *(report.get("gaps") or []), *(report.get("uncertainty") or [] if isinstance(report.get("uncertainty"), list) else [])]))
    return {"system": system, "question_id": question_id, "repeat": repeat, "status": status, "answer": answer, "claims": claims, **meta}


def markdown_report(text: str, *, system, question_id, repeat=1, status="ok", **meta) -> dict:
    refs = {}
    for m in _REFDEF.finditer(text or ""):
        refs[m.group(1) or m.group(2)] = m.group(3).rstrip(".,;")
    body = text or ""
    cut = re.search(r"^#+\s*(references|sources|bibliography)\b", body, re.I | re.M)
    if cut:
        body = body[:cut.start()]
    claims = []
    for para in re.split(r"\n\s*\n", body):
        para = para.strip()
        if not para or para.startswith("#"):
            continue
        for s in _SENT.split(re.sub(r"\s+", " ", para)):
            urls = [u for _, u in _INLINE.findall(s)] + [u.rstrip(".,;") for u in _BARE.findall(_INLINE.sub("", s))]
            urls += [refs[n] for n in _REF.findall(s) if n in refs]
            plain = _REF.sub("", _INLINE.sub(r"\1", s)).strip(" -*")
            if len(plain.split()) < 4:
                continue
            seen = []
            for u in urls:
                if u not in seen:
                    seen.append(u)
            claims.append({"text": plain, "citations": [{"url": u, "quote": None} for u in seen]})
    return {"system": system, "question_id": question_id, "repeat": repeat, "status": status, "answer": text or "", "claims": claims, **meta}


def main(argv=None):
    """Normalise a directory of another system's Markdown reports, named <question_id>-r<repeat>.md."""
    import argparse, json, os, re
    ap = argparse.ArgumentParser()
    ap.add_argument("--system", required=True)
    ap.add_argument("--dir", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    n = 0
    with open(a.out, "w", encoding="utf-8") as out:
        for name in sorted(os.listdir(a.dir)):
            m = re.fullmatch(r"([A-Z]\d+)-r(\d+)\.md", name)
            if not m:
                continue
            text = open(os.path.join(a.dir, name), encoding="utf-8").read()
            rec = markdown_report(text, system=a.system, question_id=m.group(1), repeat=int(m.group(2)), status="ok" if text.strip() else "empty")
            out.write(json.dumps(rec) + "\n"); n += 1
    print(f"{a.system}: {n} reports -> {a.out}")


if __name__ == "__main__":
    main()
