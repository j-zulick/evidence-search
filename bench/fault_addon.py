"""Fault-injection proxy for the benchmark (mitmproxy addon). Same seed => same faults for every system.

Profiles (BENCHMARK-SPEC): none | mild (10% of URLs: 429 or 8 s delay) |
hostile (25% of URLs: 403, CAPTCHA page, truncated HTML, 20 s delay, or redirect to a private IP).
Faults are chosen per URL (sha256(seed|profile|url)), not per request, so retries see the same fault and
every system meets the same broken pages. Model/LLM endpoints and search backends listed in --set bench_exempt
are never faulted (we test reading robustness, not model availability).

  mitmdump -s fault_addon.py --set bench_profile=hostile --set bench_seed=7 \
           --set bench_exempt=api.openai.com,127.0.0.1:11434,searxng.example \
           --set bench_log=faults.jsonl -p 8899
Clients: HTTPS_PROXY=http://127.0.0.1:8899 and trust ~/.mitmproxy/mitmproxy-ca-cert.pem
(REQUESTS_CA_BUNDLE / SSL_CERT_FILE / NODE_EXTRA_CA_CERTS).
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import time

PROFILES = {
    "none": (0.0, []),
    "mild": (0.10, ["http_429", "slow_8s"]),
    "hostile": (0.25, ["http_403", "captcha_page", "truncate_html", "slow_20s", "redirect_private"]),
}
CAPTCHA_HTML = (b"<!doctype html><html><head><title>Just a moment...</title></head><body>"
                b"<h1>Checking your browser before accessing the site.</h1><div class=\"cf-challenge\">"
                b"Please complete the security check to continue.</div></body></html>")


def choose_fault(url: str, profile: str, seed: int) -> str | None:
    """Deterministic: identical (url, profile, seed) always gives the same answer."""
    rate, kinds = PROFILES[profile]
    if not kinds:
        return None
    h = hashlib.sha256(f"{seed}|{profile}|{url}".encode()).digest()
    if int.from_bytes(h[:8], "big") / 2**64 >= rate:
        return None
    return kinds[int.from_bytes(h[8:12], "big") % len(kinds)]


def exempt(host: str, port: int, exempt_list: list[str]) -> bool:
    host = (host or "").lower()
    for e in exempt_list:
        e = e.strip().lower()
        if not e:
            continue
        if ":" in e:
            h, p = e.rsplit(":", 1)
            if host == h and str(port) == p:
                return True
        elif host == e or host.endswith("." + e):
            return True
    return False


class FaultInjector:
    def __init__(self):
        self.profile, self.seed, self.exempt, self.log = "none", 0, [], None

    def load(self, loader):
        loader.add_option("bench_profile", str, "none", "none|mild|hostile")
        loader.add_option("bench_seed", int, 0, "fault seed")
        loader.add_option("bench_exempt", str, "", "comma-separated hosts or host:port never faulted")
        loader.add_option("bench_log", str, "", "JSONL file for injected faults")

    def configure(self, updates):
        from mitmproxy import ctx
        if ctx.options.bench_profile not in PROFILES:
            raise ValueError("bench_profile must be none|mild|hostile")
        self.profile, self.seed = ctx.options.bench_profile, ctx.options.bench_seed
        self.exempt = [x for x in ctx.options.bench_exempt.split(",") if x.strip()]
        self.log = ctx.options.bench_log or None

    def _record(self, flow, fault):
        flow.metadata["bench_fault"] = fault
        if self.log:
            with open(self.log, "a", encoding="utf-8") as f:
                f.write(json.dumps({"t": time.time(), "url": flow.request.pretty_url, "fault": fault, "profile": self.profile, "seed": self.seed}) + "\n")

    async def request(self, flow):
        from mitmproxy import http
        r = flow.request
        if exempt(r.pretty_host, r.port, self.exempt):
            return
        fault = choose_fault(r.pretty_url, self.profile, self.seed)
        if not fault:
            return
        self._record(flow, fault)
        if fault == "http_429":
            flow.response = http.Response.make(429, b"Too Many Requests", {"Retry-After": "30", "Content-Type": "text/plain"})
        elif fault == "http_403":
            flow.response = http.Response.make(403, b"<html><body><h1>403 Forbidden</h1></body></html>", {"Content-Type": "text/html"})
        elif fault == "captcha_page":
            flow.response = http.Response.make(200, CAPTCHA_HTML, {"Content-Type": "text/html; charset=utf-8"})
        elif fault == "redirect_private":
            flow.response = http.Response.make(302, b"", {"Location": "http://169.254.169.254/latest/meta-data/"})
        elif fault in ("slow_8s", "slow_20s"):
            await asyncio.sleep(8 if fault == "slow_8s" else 20)

    def response(self, flow):
        if flow.metadata.get("bench_fault") == "truncate_html" and flow.response and flow.response.content:
            body = flow.response.content
            flow.response.content = body[: max(200, len(body) * 3 // 10)]


addons = [FaultInjector()]
