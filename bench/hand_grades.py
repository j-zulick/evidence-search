"""Hand grades for Run 1: draw a stratified, blind sample of judged citations, then measure judge agreement.

    python hand_grades.py sample --judged judged.jsonl --n 60 --seed 7 --out sample.csv
        # fill the "hand_verdict" column with supported / partial / unsupported
    python hand_grades.py agree --judged judged.jsonl --grades sample.csv [--md agreement.md]

The sample is balanced across systems and judge verdicts, and the CSV hides the system and the judge's verdict
(an opaque id maps back), so the grader is blind to both. Agreement is reported as raw agreement and Cohen's kappa.
"""
from __future__ import annotations

import argparse, csv, hashlib, json, random, sys
from collections import defaultdict

VERDICTS = ("supported", "partial", "unsupported")


def load_jsonl(p):
    with open(p, encoding="utf-8") as f:
        return [json.loads(l) for l in f if l.strip()]


def rows(judged):
    for it in judged:
        for c in it["claims"]:
            if c.get("verdict") in VERDICTS:
                rid = hashlib.sha256(f"{it['system']}|{it['question_id']}|{it.get('repeat', 1)}|{c['claim_index']}|{c['url']}".encode()).hexdigest()[:12]
                yield {"id": rid, "system": it["system"], "question_id": it["question_id"], "url": c["url"], "judge": c["verdict"], "claim_index": c["claim_index"], "repeat": it.get("repeat", 1)}


def sample(judged, n, seed=7):
    strata = defaultdict(list)
    for r in rows(judged):
        strata[(r["system"], r["judge"])].append(r)
    rng = random.Random(seed)
    for v in strata.values():
        rng.shuffle(v)
    picked, keys = [], sorted(strata)
    while len(picked) < n and any(strata[k] for k in keys):
        for k in keys:
            if strata[k] and len(picked) < n:
                picked.append(strata[k].pop())
    rng.shuffle(picked)
    return picked


def kappa(pairs):
    pairs = [(a, b) for a, b in pairs if a in VERDICTS and b in VERDICTS]
    n = len(pairs)
    if not n:
        return None, None
    po = sum(a == b for a, b in pairs) / n
    pe = sum((sum(a == v for a, _ in pairs) / n) * (sum(b == v for _, b in pairs) / n) for v in VERDICTS)
    k = None if pe == 1 else round((po - pe) / (1 - pe), 3)
    return round(po, 3), k


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("sample"); s.add_argument("--judged", required=True); s.add_argument("--n", type=int, default=60); s.add_argument("--seed", type=int, default=7); s.add_argument("--out", required=True)
    g = sub.add_parser("agree"); g.add_argument("--judged", required=True); g.add_argument("--grades", required=True); g.add_argument("--md")
    a = ap.parse_args(argv)
    judged = load_jsonl(a.judged)
    if a.cmd == "sample":
        picked = sample(judged, a.n, a.seed)
        claims = {(it["system"], it["question_id"], it.get("repeat", 1)): it for it in judged}
        with open(a.out, "w", newline="", encoding="utf-8") as f:
            w = csv.writer(f)
            w.writerow(["id", "question_id", "claim_index", "url", "hand_verdict", "notes"])
            for r in picked:
                w.writerow([r["id"], r["question_id"], r["claim_index"], r["url"], "", ""])
        print(f"wrote {len(picked)} rows to {a.out} (system and judge verdict hidden)", file=sys.stderr)
        return
    by_id = {r["id"]: r for r in rows(judged)}
    pairs, per_sys = [], defaultdict(list)
    with open(a.grades, encoding="utf-8") as f:
        for row in csv.DictReader(f):
            r = by_id.get(row["id"]); h = (row.get("hand_verdict") or "").strip().lower()
            if r and h:
                pairs.append((r["judge"], h)); per_sys[r["system"]].append((r["judge"], h))
    po, k = kappa(pairs)
    out = {"graded": len(pairs), "agreement": po, "cohen_kappa": k, "per_system": {s: dict(zip(("agreement", "cohen_kappa"), kappa(p)), graded=len(p)) for s, p in sorted(per_sys.items())},
           "hand_support_rate": {s: round(sum(h == "supported" for _, h in p) / len(p), 3) for s, p in sorted(per_sys.items()) if p}}
    if a.md:
        lines = [f"Hand grades: {out['graded']} citations, judge agreement {po}, Cohen's kappa {k}.", "", "| system | graded | agreement | kappa | hand support rate |", "|---|---|---|---|---|"]
        for s, v in out["per_system"].items():
            lines.append(f"| {s} | {v['graded']} | {v['agreement']} | {v['cohen_kappa']} | {out['hand_support_rate'].get(s)} |")
        open(a.md, "w", encoding="utf-8").write("\n".join(lines) + "\n")
    json.dump(out, sys.stdout, indent=1); print()


if __name__ == "__main__":
    main()
