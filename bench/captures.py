"""Freeze cited pages once, so citation existence is checked against the same text for every system.

    python captures.py --results results/*.jsonl --out captures.json            # fetch each cited URL once
    python captures.py --results results/*.jsonl --out captures.json --resume   # keep what is already frozen
    python captures.py --from-dir saved_pages/ --out captures.json              # offline: <sha256(url)>.html + index.json

Output: {"<url>": "<visible text>"}, plus "<out>.meta.json" with status, bytes, sha256 and fetch time per URL.
The capture is independent of every system under test: it is fetched by this script, not taken from any agent's
own reading. Private and non-http(s) targets are refused, and pages are truncated at 2 MB.
"""
from __future__ import annotations

import argparse, hashlib, html, ipaddress, json, os, re, socket, sys, time, urllib.parse, urllib.request

MAX_BYTES = 2_000_000
UA = "evidence-search-bench-captures/1 (+benchmark; one request per URL)"


def visible_text(raw: str) -> str:
    raw = re.sub(r"(?is)<(script|style|noscript|template|svg)\b.*?</\1>", " ", raw)
    raw = re.sub(r"(?s)<!--.*?-->", " ", raw)
    raw = re.sub(r"(?i)<br\s*/?>|</(p|div|li|h[1-6]|tr|section|article)>", "\n", raw)
    text = html.unescape(re.sub(r"<[^>]+>", " ", raw))
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    return "\n".join(l.strip() for l in text.split("\n") if l.strip())


def public_target(url: str, resolve=socket.getaddrinfo) -> bool:
    u = urllib.parse.urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname or u.username or u.password:
        return False
    try:
        addrs = {ai[4][0] for ai in resolve(u.hostname, u.port or (443 if u.scheme == "https" else 80))}
    except OSError:
        return False
    return bool(addrs) and all(ipaddress.ip_address(a.split("%")[0]).is_global for a in addrs)


def cited_urls(results_paths) -> list[str]:
    seen, out = set(), []
    for p in results_paths:
        with open(p, encoding="utf-8") as f:
            for line in f:
                if not line.strip():
                    continue
                r = json.loads(line)
                for c in r.get("claims") or []:
                    for cit in c.get("citations") or []:
                        u = cit.get("url")
                        if u and u not in seen:
                            seen.add(u); out.append(u)
    return out


def fetch(url: str, timeout=20, opener=urllib.request.urlopen, guard=public_target):
    if not guard(url):
        return None, {"status": "refused", "reason": "not_public_http"}
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,text/plain;q=0.9,*/*;q=0.1"})
    try:
        with opener(req, timeout=timeout) as res:
            body = res.read(MAX_BYTES + 1)
            ctype = res.headers.get("content-type", "")
            final = res.geturl()
    except Exception as e:  # noqa: BLE001 - record and move on
        code = getattr(e, "code", None)
        return None, {"status": "failed", "reason": f"http_{code}" if code else type(e).__name__}
    if final != url and not guard(final):
        return None, {"status": "refused", "reason": "redirect_not_public"}
    truncated = len(body) > MAX_BYTES
    body = body[:MAX_BYTES]
    enc = re.search(r"charset=([\w-]+)", ctype)
    raw = body.decode(enc.group(1) if enc else "utf-8", errors="replace")
    text = visible_text(raw) if "html" in ctype or raw.lstrip()[:1] == "<" else raw
    return text, {"status": "ok", "bytes": len(body), "truncated": truncated, "sha256": hashlib.sha256(body).hexdigest(), "content_type": ctype.split(";")[0], "final_url": final}


def main(argv=None, fetcher=fetch, sleep=time.sleep):
    ap = argparse.ArgumentParser()
    ap.add_argument("--results", nargs="*", default=[])
    ap.add_argument("--from-dir")
    ap.add_argument("--out", required=True)
    ap.add_argument("--resume", action="store_true")
    ap.add_argument("--pause", type=float, default=1.0, help="seconds between fetches")
    a = ap.parse_args(argv)
    caps, meta = {}, {}
    meta_path = a.out + ".meta.json" if not a.out.endswith(".json") else a.out[:-5] + ".meta.json"
    if a.resume and os.path.exists(a.out):
        caps = json.load(open(a.out, encoding="utf-8"))
        meta = json.load(open(meta_path, encoding="utf-8")) if os.path.exists(meta_path) else {}
    if a.from_dir:
        index = json.load(open(os.path.join(a.from_dir, "index.json"), encoding="utf-8"))  # {url: filename}
        for url, name in index.items():
            raw = open(os.path.join(a.from_dir, os.path.basename(name)), encoding="utf-8", errors="replace").read()
            caps[url] = visible_text(raw)
            meta[url] = {"status": "ok", "source": "from_dir", "sha256": hashlib.sha256(raw.encode()).hexdigest()}
    todo = [u for u in cited_urls(a.results) if u not in caps]
    for i, url in enumerate(todo):
        text, m = fetcher(url)
        m["fetched_at"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        meta[url] = m
        if text is not None:
            caps[url] = text
        if i < len(todo) - 1 and a.pause:
            sleep(a.pause)
    json.dump(caps, open(a.out, "w", encoding="utf-8"), ensure_ascii=False)
    json.dump(meta, open(meta_path, "w", encoding="utf-8"), indent=1)
    ok = sum(1 for m in meta.values() if m.get("status") == "ok")
    print(f"captures: {ok} ok, {len(meta) - ok} not captured, {len(caps)} in {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
