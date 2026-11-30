#!/usr/bin/env python3
"""Import Google results pages captured outside the gateway into its SERP store.

    python3 bench/import_serp.py --gateway http://127.0.0.1:8788 --token-file secrets/http-client.token \
        --device mobile --session signed_in --account dedicated_test --method devtools_save \
        --query-file pages/queries.txt pages/*.html

Use it for pages saved from Chrome DevTools device mode ("Save page as", HTML only) or captured in another signed-in
browser. Each page is stripped of scripts, styles, SVG and inline images, gzipped and sent with `serp` action=import.
The gateway checks the session against the page (a page with Google's "Sign in" link is never saved as signed in) and
a signed-in page must be labelled as the dedicated test account. The query of each page is read from its <title>
("<query> - Google Search") unless --query or --query-file (one query per line, in file order) is given.
Standard library only; the token is read from a file and never printed.
"""
import argparse
import base64
import gzip
import html as htmllib
import json
import re
import sys
import urllib.error
import urllib.request

STRIP = [re.compile(p, re.I | re.S) for p in (r"<script\b.*?</script>", r"<style\b.*?</style>", r"<svg\b.*?</svg>",
                                             r"<noscript\b.*?</noscript>", r"<link\b[^>]*>")]
DATA_URI = re.compile(r"""(src|srcset)=(["'])data:[^"']*\2""", re.I)
TITLE = re.compile(r"<title[^>]*>(.*?)</title>", re.I | re.S)


def slim(page: str) -> str:
    for rx in STRIP:
        page = rx.sub("", page)
    return DATA_URI.sub(r'\1=""', page)


def query_from_title(page: str):
    m = TITLE.search(page)
    if not m:
        return None
    t = htmllib.unescape(re.sub(r"\s+", " ", m.group(1))).strip()
    t = re.sub(r"\s+-\s+Google(\s+Search)?$", "", t)
    return t or None


def payload(page: str, query: str, a) -> dict:
    gz = base64.b64encode(gzip.compress(slim(page).encode("utf-8"), 9)).decode("ascii")
    args = {"action": "import", "query": query, "devices": [a.device], "sessions": [a.session], "capture_method": a.method,
            "html_gz_b64": gz, "language": a.language}
    if a.account:
        args["account"] = a.account
    if a.location:
        args["location"] = a.location
    if a.captured_at:
        args["captured_at"] = a.captured_at
    return args


def call(gw, token, args, timeout=60):
    req = urllib.request.Request(gw.rstrip("/") + "/v1/call", data=json.dumps({"tool": "serp", "arguments": args}).encode(),
                                 headers={"content-type": "application/json", "authorization": "Bearer " + token})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        return {"status": "http_%d" % e.code, "error": True}


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    p.add_argument("pages", nargs="+")
    p.add_argument("--gateway", required=True)
    p.add_argument("--token-file", required=True)
    p.add_argument("--device", choices=["desktop", "mobile", "tablet"], default="desktop")
    p.add_argument("--session", choices=["signed_out", "signed_in", "signed_in_unpersonalized"], default="signed_out")
    p.add_argument("--account", choices=["dedicated_test"])
    p.add_argument("--method", choices=["browser_pane", "devtools_save", "other"], default="devtools_save")
    p.add_argument("--language", default="en")
    p.add_argument("--location")
    p.add_argument("--captured-at")
    p.add_argument("--query")
    p.add_argument("--query-file")
    a = p.parse_args(argv)
    token = open(a.token_file).read().strip()
    queries = [l.split("|")[-1].strip() for l in open(a.query_file) if l.strip()] if a.query_file else []
    out = []
    for i, f in enumerate(a.pages):
        page = open(f, encoding="utf-8", errors="replace").read()
        q = a.query or (queries[i] if i < len(queries) else None) or query_from_title(page)
        if not q:
            out.append({"file": f, "status": "no_query"})
            continue
        r = call(a.gateway, token, payload(page, q, a))
        out.append({"file": f, "query": q, "status": r.get("status"), "search_id": r.get("search_id"),
                    "condition": r.get("condition"), "results": len(r.get("results") or []), "reason": r.get("reason")})
    print(json.dumps(out, indent=1))
    return 0 if all(o["status"] in ("ok", "no_results") for o in out) else 1


if __name__ == "__main__":
    sys.exit(main())
