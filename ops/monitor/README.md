# Monitors

Two small, dependency-free monitors that run on a schedule against the gateway's HTTP API. Each prints one JSON
object and exits `0` (ok), `2` (alert) or `1` (monitor error), so any scheduler or alert relay can use them.

| Mode | What it checks | Suggested schedule |
|---|---|---|
| `engines` | One probe per search route: `google_direct`, `duckduckgo_direct`, and each SearXNG engine. Classifies each route as healthy, captcha, cooldown, rate_limited, zero_results, bad_links, auth_error or error. Alerts at once on captcha, errors or bad links; on cooldowns and zero results only when they repeat. | every 6 h (at most 4 Google queries a day) |
| `citations` | Re-runs `verify_citation(check_live: true)` for every citation in the listed jobs and alerts when a citation gets worse (for example `unchanged` → `quote_removed`). Reports durability: % still live, % still checkable from the snapshot. | weekly |

```bash
# engines: a client granted google_search, duckduckgo_search, research_search
RESEARCH_TOKEN_FILE=monitor.token node ops/monitor/run-monitor.mjs engines --state state/engines.json
# citations: jobs are private to the client that started them, so use that client's token
RESEARCH_TOKEN_FILE=app.token node ops/monitor/run-monitor.mjs citations --jobs jobs.json --state state/citations.json
```

The token file must be owner-only (`chmod 600`); the token is never printed. The gateway URL defaults to
`http://127.0.0.1:8788/` (`RESEARCH_GATEWAY_URL`). Plain HTTP is refused for anything other than localhost.

First live run (8 Nov 2026): google_direct, duckduckgo_direct, bing and yacy healthy. Brave was rate-limited upstream,
which is reported but alerts only if it repeats. The citations run re-checked 15 of 15 citations: 100 % still live.
