# Changelog

## v0.2.0 — See it work

### Added
- **Web app** (`app/`). Ask a question, watch sources get searched and read live, then read the report with every
  citation shown as its exact quote. **Re-check live** runs `verify_citation` and shows snapshot integrity, quote
  position, live drift and NLI support as badges. Exports to Markdown, JSON and Word.
  - Dependency-free server; the gateway token stays server-side.
  - Strict CSP, CSRF check, server-sent events with resume.
  - 8 server tests and 14 browser checks, including axe WCAG 2.1 AA in light and dark.
- **Replay demo** (`node app/demo/replay-gateway.mjs`). Serves a real job through the web app with no network and
  no keys.
- **A real example** (`docs/examples/pep-779`): report, JSON export, a live `verify_citation` result and the
  public-domain WARC capture.
- **`gateway/bin/verify-warc.mjs`**: checks a capture offline (WARC digests, text hash, exact quote).
- **Tavily-compatible `POST /search`**, so agent frameworks that speak Tavily can use the engine as a self-hosted
  backend.
- **Monitors** (`ops/monitor/`):
  - an engine-health probe for every search route;
  - a citation-rot re-check that reports durability.
- **Deployment:** the web app in Compose, an nginx snippet, and a second, job-only client created by
  `scripts/setup.sh`.

### Fixed (found by running the live stack)
- **Report synthesis with reasoning models.** Every research job's report failed with HTTP 400, because these models
  reject `temperature` other than 1. Synthesis now omits it and raises the completion cap, since reasoning tokens
  count against that cap.
- **Query planner:**
  - A small local model returned two JSON objects back to back, and the planner rejected the plan. It now takes the
    first complete object that has queries.
  - The paid fallback sent `temperature` and `max_tokens`, which reasoning models reject. Both are now handled.
- **Job ownership in the web app.** A job owned by another client is a 404, not a gateway error.

## v0.1.0 — Citations you can re-check
First release:
- routed, fused search with browser routes for Google and DuckDuckGo;
- an SSRF-safe reading ladder;
- research jobs with exact-quote citations and WARC capture;
- `verify_citation` with drift and NLI support;
- 18 MCP tools;
- the benchmark kit.
