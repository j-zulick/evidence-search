# Architecture

## Components

| Component | Language | Role |
|---|---|---|
| `gateway/` | Node 24 | MCP + HTTP server. Auth, tool grants, rate limits, search routing, reading ladder, research jobs, evidence store, citation verification. |
| `services/camoufox-reader` | Python | Stealth Firefox (Camoufox) for JavaScript pages and for the browser-only Google and DuckDuckGo search routes. Enforces its own address policy on every browser request. |
| `services/nli-scorer` | Python | CPU NLI cross-encoder (`DeBERTa-v3-base-mnli-fever-anli`) that scores whether a passage supports a claim. No network at runtime. |
| SearXNG | external image | Meta-search over Brave, Bing, Wikipedia, arXiv, etc. JSON API only, private network only. |
| Local LLM | external image | Any OpenAI-compatible server (llama.cpp, Ollama, vLLM) for planning and synthesis. |
| Firecrawl, Byparr | optional | Extra reading tiers for hard pages, off by default. |

## Search

`research_search` goes through an engine router:

1. **Intent routing (`rules-rrf-v2`).** The query is classified (general, technical, scholarly, news, comparison) and
   up to three compatible engines are chosen. Engines that can't honour the request are listed with a reason, for
   example `time_range_not_supported`, `cooldown` or `explicit_only`.
2. **Fusion.** Results are merged with reciprocal-rank fusion. URLs are normalized (tracking parameters stripped,
   identity parameters kept), duplicates from one engine get one vote, and topic match and domain diversity
   re-rank the shortlist.
3. **Browser routes.** The engine names `google` and `duckduckgo` go to the Camoufox routes instead of SearXNG,
   because both challenge datacenter HTTP clients. Google now wraps result links in opaque `/goto` tokens; the
   browser resolves them in-page (scroll into view, then a referer-bound request) so results carry real destination
   URLs. Both routes have per-query intervals (about 20 s / 10 s), daily caps and long cooldowns after a CAPTCHA.
   In automatic mode one browser route can be added as a supplement, and if it is rate-limited the search
   continues without it.
4. **Profiles.** `research_profile_search` queries OpenAlex + Semantic Scholar (merged by DOI) or GitHub (stars,
   license, archived, last push).

Engine health, cooldowns and counters are exposed by `research_status`.

## Reading ladder

`read_page` / `search_and_read` / research jobs read through a ladder:

1. **Native fetch.** DNS is resolved once and pinned, every resolved address is checked (private, loopback,
   link-local, metadata, CGNAT, NAT64, IPv4-mapped IPv6), redirects are re-checked hop by hop, and size and time are
   bounded.
2. **Firecrawl** (optional) for thin or JavaScript-heavy pages.
3. **Camoufox render.** The browser runs with a request interceptor that applies the same address policy to every
   sub-resource and redirect.
4. **Byparr clearance** (optional) for interstitial challenges, with per-domain intervals and daily caps.

PDF and image OCR run in a separate worker with no network access when it is configured.

## Research jobs

`research_start` launches a bounded background job. The defaults are also the maximums: 5 minutes, 30 searches,
20 pages and 8,000 characters per page, and callers can only lower them. The agent:

1. plans 1–5 queries (local model; the paid fallback is off in free modes);
2. searches, filters by allow/block domains, and reads the top sources;
3. saves each read as an **evidence record** (`n03.evidence/1.0.1`): requested and final URL, timestamps, renderer,
   SHA-256 of the cleaned text, and a WARC/1.1 capture;
4. asks the model for findings with exact quotes, then validates every quote against the stored text (see
   [EVIDENCE.md](EVIDENCE.md));
5. returns the report: findings, contradictions, gaps, uncertainty, sources, failures and the stop reason.

Jobs survive restarts (SQLite plus startup recovery), report progress for streaming UIs, can be cancelled, and
accept idempotency keys.

## Security model

- **Clients.** Each client has a bearer token. Only its SHA-256 is stored. Each client also has an explicit tool
  list and a per-minute rate limit. Host and Origin headers are validated (DNS-rebinding protection).
- **Containers.** Read-only root filesystems, `cap_drop: ALL`, `no-new-privileges`, non-root users, and service
  ports bound to localhost or a private network.
- **Egress.** Each service applies the SSRF policy itself. In production, host firewall rules also block the
  research containers from reaching private ranges.
- **Prompt injection.** Page text is data. The planner and synthesizer return strict JSON. Model output never turns
  into a tool call or a URL fetch, and quotes are checked mechanically.
- **Observability.** OpenTelemetry spans carry only allow-listed metadata (tool, engine, tier, durations,
  hashed client id). They never include query text, URL paths or page text. A log-scan script checks the
  deployed containers for secrets and page text.
