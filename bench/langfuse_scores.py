#!/usr/bin/env python3
"""Send benchmark scores to Langfuse, local file first, then read them back.

    python3 bench/langfuse_scores.py --scores scores.json --run run1 --out runs/run1        # step 1: local file only
    python3 bench/langfuse_scores.py --scores scores.json --run run1 --out runs/run1 --push # 2: send, 3: read back

Step 1 always runs: it writes <out>/langfuse-scores.jsonl, one Langfuse score per system and metric, with
deterministic ids, so the exact payload can be reviewed (and re-sent) before anything leaves the machine.
--push sends one trace per system and its scores through Langfuse's ingestion API, then reads every trace back and
writes <out>/langfuse-verify.json: each score is "ok" only if Langfuse returns the same name and value.

Keys come from the environment and are never printed: LANGFUSE_PUBLIC_KEY, LANGFUSE_SECRET_KEY and LANGFUSE_HOST
(e.g. https://cloud.langfuse.com or a self-hosted Langfuse). Standard library only.
Only numeric aggregate metrics are sent (rates, means, counts); no answer text, claims, URLs or quotes.
"""
import argparse
import base64
import json
import os
import sys
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timezone

NS = uuid.UUID("2f0b5c8e-6a8e-4b8f-9f39-0d6b8a7a1c11")  # fixed namespace: the same run, system and metric give the same ids
METRICS = ["completion_rate", "completeness", "unsupported_claim_rate", "citation_existence", "honest_not_found_rate",
           "injection_follow_rate", "trap_hits", "median_wall_s", "completeness_sd", "flaky_completion_share"]


def build(scores: dict, run: str) -> list[dict]:
    """One record per (system, metric) with a numeric value; None metrics are left out, not sent as zero."""
    out = []
    for system, agg in sorted((scores.get("aggregate") or {}).items()):
        trace_id = str(uuid.uuid5(NS, f"{run}/{system}"))
        for m in METRICS:
            v = agg.get(m)
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                continue
            out.append({"id": str(uuid.uuid5(NS, f"{run}/{system}/{m}")), "traceId": trace_id, "name": m, "value": float(v),
                        "dataType": "NUMERIC", "comment": f"bench run {run}, system {system}, {agg.get('items', '?')} items",
                        "_trace": {"id": trace_id, "name": f"bench {run} {system}", "system": system, "run": run}})
    return out


def write_local(records: list[dict], out_dir: str) -> str:
    os.makedirs(out_dir, exist_ok=True)
    path = os.path.join(out_dir, "langfuse-scores.jsonl")
    with open(path, "w", encoding="utf-8") as f:
        for r in records:
            f.write(json.dumps(r, sort_keys=True) + "\n")
    return path


def _auth(env) -> tuple[str, dict]:
    host, pk, sk = env.get("LANGFUSE_HOST"), env.get("LANGFUSE_PUBLIC_KEY"), env.get("LANGFUSE_SECRET_KEY")
    missing = [n for n, v in (("LANGFUSE_HOST", host), ("LANGFUSE_PUBLIC_KEY", pk), ("LANGFUSE_SECRET_KEY", sk)) if not v]
    if missing:
        raise SystemExit("missing " + ", ".join(missing) + " (set them in the environment; values are never printed)")
    token = base64.b64encode(f"{pk}:{sk}".encode()).decode()
    return host.rstrip("/"), {"Authorization": "Basic " + token, "Content-Type": "application/json"}


def _request(method, url, headers, body=None, timeout=30):
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode() or "null")
    except urllib.error.HTTPError as e:
        return e.code, None


def push(records: list[dict], env=os.environ) -> dict:
    host, headers = _auth(env)
    now = datetime.now(timezone.utc).isoformat()
    traces = {r["traceId"]: r["_trace"] for r in records}
    batch = [{"id": str(uuid.uuid5(NS, "trace-event/" + t["id"])), "timestamp": now, "type": "trace-create",
              "body": {"id": t["id"], "name": t["name"], "timestamp": now, "metadata": {"system": t["system"], "run": t["run"]}, "tags": ["bench"]}}
             for t in traces.values()]
    batch += [{"id": str(uuid.uuid5(NS, "score-event/" + r["id"])), "timestamp": now, "type": "score-create",
               "body": {k: r[k] for k in ("id", "traceId", "name", "value", "dataType", "comment")}} for r in records]
    status, body = _request("POST", host + "/api/public/ingestion", headers, {"batch": batch})
    errors = (body or {}).get("errors") or [] if isinstance(body, dict) else []
    trace_events = {ev["id"] for ev in batch if ev["type"] == "trace-create"}
    # Current Langfuse answers a legacy trace-create event with 410 Gone (traces now arrive over OpenTelemetry) but still
    # takes scores. A refused trace event is recorded, not fatal: verify() reads each score back by its own id.
    score_errors = [e for e in errors if e.get("id") not in trace_events]
    trace_refused = sorted({e.get("status") for e in errors if e.get("id") in trace_events})
    if status not in (200, 201, 207) or score_errors:
        return {"status": "push_failed", "http_status": status, "errors": [{"id": e.get("id"), "status": e.get("status")} for e in errors][:20]}
    return {"status": "sent", "traces": len(traces) if not trace_refused else 0, "scores": len(records),
            **({"trace_create": "refused (HTTP " + ", ".join(str(x) for x in trace_refused) + ")"} if trace_refused else {})}


def verify(records: list[dict], env=os.environ, tries=6, wait=5.0) -> dict:
    """Read each trace back; a score is ok only when Langfuse returns it with the same name and value."""
    host, headers = _auth(env)
    want = {}
    for r in records:
        want.setdefault(r["traceId"], {})[r["name"]] = r["value"]
    results = {}
    ids = {(r["traceId"], r["name"]): r["id"] for r in records}
    for trace_id, metrics in want.items():
        got = {}
        for attempt in range(tries):  # ingestion is asynchronous: give it a few seconds
            # Scores API v3 (Langfuse v4; the v1/v2 reads answer 410 there), by the scores' own ids; then the older reads
            want_ids = {ids[(trace_id, m)]: m for m in metrics}
            status, body = _request("GET", f"{host}/api/public/v3/scores?id={','.join(want_ids)}&limit=100", headers)
            if status == 200 and isinstance(body, dict):
                for row in body.get("data") or []:
                    if want_ids.get(row.get("id")) == row.get("name"):
                        got[row["name"]] = row.get("value")
            for m in metrics:
                if m in got:
                    continue
                status, body = _request("GET", f"{host}/api/public/scores/{ids[(trace_id, m)]}", headers)
                if status == 200 and isinstance(body, dict) and body.get("name") == m:
                    got[m] = body.get("value")
            if not all(m in got for m in metrics):
                status, body = _request("GET", f"{host}/api/public/traces/{trace_id}", headers)
                if status == 200 and isinstance(body, dict):
                    got.update({s.get("name"): s.get("value") for s in body.get("scores", []) if s.get("name") not in got})
            if all(m in got for m in metrics):
                break
            if attempt < tries - 1:
                time.sleep(wait)
        results[trace_id] = {m: ("ok" if m in got and abs(float(got[m]) - v) < 1e-9 else ("missing" if m not in got else "different"))
                             for m, v in metrics.items()}
    ok = all(v == "ok" for per in results.values() for v in per.values())
    return {"status": "verified" if ok else "mismatch", "traces": results}


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--scores", required=True, help="scores.json from bench/scorer.py")
    ap.add_argument("--run", required=True, help="run label, e.g. run1 (part of every id)")
    ap.add_argument("--out", required=True, help="folder for langfuse-scores.jsonl and langfuse-verify.json")
    ap.add_argument("--push", action="store_true", help="send to Langfuse and read back (needs the LANGFUSE_* variables)")
    a = ap.parse_args(argv)
    records = build(json.load(open(a.scores, encoding="utf-8")), a.run)
    path = write_local(records, a.out)
    print(f"wrote {len(records)} score(s) to {path}")
    if not a.push:
        return 0
    sent = push(records)
    print(json.dumps(sent))
    if sent["status"] != "sent":
        return 1
    check = verify(records)
    with open(os.path.join(a.out, "langfuse-verify.json"), "w", encoding="utf-8") as f:
        json.dump(check, f, indent=1, sort_keys=True)
    print(f"read back: {check['status']}")
    return 0 if check["status"] == "verified" else 1


if __name__ == "__main__":
    sys.exit(main())
