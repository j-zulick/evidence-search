# Changelog

## v1.7.0 — Crawler 2.0

### Changed
- **Crawler is crawlee-server 2.0** (github.com/j-zulick/crawlee-server), the code live on the server since 15 November.
  New: optional Firecrawl rendering (`render=auto|always|never`; set `FIRECRAWL_URL` and `FIRECRAWL_API_KEY_FILE` on
  the crawler), recovery of pages blocked for plain HTTP, `mode=map`, a per-crawl render budget, and `fetched_via` on
  every record. JSON-LD blocks no longer make server-rendered pages look JavaScript-built. No gateway change: the crawl
  tools pass the new fields through. Crawler tests: 22 (10 new, offline, against a fake Firecrawl API).

### Fixed
- `profile: company`: dates known only to the year or month no longer show as `2011-00-00`, and companies rank
  above namesake places and works (found in a live check against Wikidata).

## v1.6.0 — Companies, roles and sign-up

### Added
- **Company research.** `research_profile_search` with `profile: company` returns Wikidata facts (official site, HQ,
  founded, employees, industry, ticker; preferred-rank values, referenced items labelled) and, when
  `RESEARCH_SEC_USER_AGENT` is set (SEC fair-access rule), recent 10-K, 10-Q, 8-K and other material filings from SEC
  EDGAR with direct archive links. Organisations are ranked before other entities with the same name.
- **Role research.** `profile: roles` lists open roles from the public Greenhouse, Lever and Ashby boards a company
  publishes. The query names up to three boards and optional keywords (`"acme, globex: seo manager"`); every board is
  tried on every provider, results are merged, keyword-filtered and sorted newest first, with location, remote,
  department, employment type and (Ashby) salary. Board names are reduced to `a-z 0-9 -`, so they can't change the
  fixed API URLs.
- **Self-service sign-up** (`RESEARCH_SIGNUP=invite|open`, `docs/SIGNUP.md`). `POST /v1/signup` creates a client and
  returns its token once; it works at once, no restart. Invites are stored hashed with a preset, a daily limit, uses
  and an expiry (`clients.mjs invite`). Open sign-up is limited to the `simple` or `search` preset. Per-IP and total
  caps; `POST /v1/signup/revoke` lets a client delete itself.
- **Published signer fingerprint.** `gateway/bin/signer-fingerprint.mjs` prints the package signing key's public half
  and SHA-256 fingerprint and can write `signer.pub.pem` and `SIGNER.md` to publish. `research_status` reports
  `research_jobs.signing.key_sha256`. The private key is never printed or written.
- **Run 1 benchmark kit** (`bench/run1/run1.sh`): frozen captures of every cited page (`bench/captures.py`, public
  targets only), repeat stability in the scorer (`completeness_sd`, `flaky_completion_share`), a blind LLM judge on
  the frozen text with a prompt-hash cache (`bench/judge.py`), a balanced, blind hand-grade sample with Cohen's kappa
  (`bench/hand_grades.py`), and a command line for the Markdown adapter.

### Changed
- `research_profile_search` accepts `num_results` up to 50 (roles); papers and GitHub stay capped at 20.

## v1.5.0 — Search visibility

### Added
- **`serp_features`: Google's results page as data.** Whether an AI Overview showed and which sources it cited
  (SerpApi, including its deferred `google_ai_overview` follow-up), People Also Ask questions and who answers them
  (AI-written answers flagged), the featured snippet owner, local pack, knowledge panel, top stories, videos, shopping,
  discussions, ads, related searches and the organic ranks, in one shape for SerpApi and Serper. The browser route
  reports which blocks were shown (`coverage: presence_only`).
- **Traditional vs AI Overview segments.** With `target_domain`, each query is `no_ai_overview`, `ai_overview_cited`,
  `ai_overview_not_cited` or `ai_overview_citations_unknown`, plus snippet and PAA ownership. `samples` (1–3) repeats
  the query and reports a trigger rate and a citation rate with counts, since AI Overviews vary between looks.
- **GEO tracker** (`geo_track_run`, `geo_report`): tracked sets of a target domain, competitors, queries and target
  pages; ranks, visibility, share of voice and tracked-page changes over time. With `serp_features: true` it adds AI
  Overview share and citation share for the target and each competitor, snippets and PAA answers owned. Markdown and
  CSV reports; scheduled runs through `ops/monitor/run-monitor.mjs geo`.
- `seo` client preset; OAuth scope `research:geo`; `docs/GEO.md`; a fictional example set.

### By design
- Every look is a billed SERP API query counted against the same daily caps as `google_search`; each snapshot keeps
  the SHA-256 of the exact API response.
- Gemini grounded results are never used for tracking (the Gemini API terms forbid it).

## v1.4.0 — Google-grounded

### Added
- **Google-grounded answers beside the verified report.** In the web app, **Ask Google (grounded)** sends the question
  to Gemini with Grounding with Google Search and shows the answer, its sources and Google's Search Suggestions exactly
  as returned, in a panel of its own. The Evidence Search report stays separate, so a reader can compare a fast,
  broad answer with one whose every claim is matched to a saved quote.
- `grounded_answer` (over `/v1/call`, for clients you grant it to): answer, sources, text-to-source links, search
  queries, Search Suggestions HTML and queries used. `research_status.google_grounded` shows model and daily usage.
- **Query caps:** `RESEARCH_GROUNDING_DAILY_QUERY_CAP` (billed searches per UTC day) and
  `RESEARCH_GROUNDING_MAX_QUERIES_PER_REQUEST`. In the web app a grounded answer also counts against the per-user
  daily search limit.
- `docs/GROUNDING.md`: setup, cost, and how each requirement of the Gemini API grounding terms is met.

### By design
- Grounded results are not stored, crawled, archived, analyzed, ranked or fed into research jobs, and the tool is not
  registered on MCP, because the Gemini API terms for grounding forbid those uses. Off unless `GEMINI_API_KEY` is set.
- `scripts/release-check.mjs` counts MCP tools only, so the README's MCP count stays 28.

## v1.3.0 — Any model

### Added
- **`MODEL_MODE=openrouter`.** One OpenRouter key reaches models from many vendors. Each role can use its own model:
  `OPENROUTER_MODEL` for page analysis (and the default for the others), `OPENROUTER_SYNTHESIS_MODEL` for writing the
  cited report, `OPENROUTER_PLANNER_MODEL` for the planner's fallback. `OPENROUTER_FALLBACK_MODELS` lists up to three
  models tried in order if the primary is unavailable. Optional `HTTP-Referer` / `X-Title` attribution headers.
- `research_status.model_mode` reports provider, model ids and endpoint host for OpenRouter; the key is never shown.
- `docs/MODELS.md`: how to choose between `local`, `free-tier`, `paid` and `openrouter`.

### Unchanged
- An incomplete OpenRouter setting stops the gateway at startup; there is no silent fallback to another paid provider.
- Search, reading, quote matching, hashing and WARC capture never call a model.

## v1.2.0 — Simple

### Added
- **Five simple tools that cover the whole flow:**
  - `search`: Google and the open web in one list, or either alone, with `site`, `exclude_sites` and `filetype`
    applied as operators and as a post-filter;
  - `read`;
  - `research`: waits for the cited answer, or returns a `job_id` to collect later;
  - `verify`: checks the live page by default;
  - `status`: a short summary.

  The `simple` client preset grants only these five and is now the default in `gateway/bin/clients.mjs`.
- **One-box web app.** The search box and the source choice come first; time, file type, language, SafeSearch,
  "only this site" and "leave out sites" sit under More filters. Filters are kept in the shareable URL.
- **Lite stack** (`deploy/compose.lite.yaml`, `.env.lite.example`): gateway, SearXNG and web app in about 1 GB.
  It has no browser container, so Google comes through a SERP API key. `scripts/setup.sh <name> --lite` sets it up.
- **`scripts/setup.sh --simple`** creates a five-tool client for the full stack.
- **`RESEARCH_STDIO_TOOLS=simple`** limits the local stdio MCP server to the five tools.
- `docs/SIMPLE.md`, with one-line setups for Claude Code, Claude Desktop, Cursor, n8n and curl.

### Changed
- The web app's search API uses the single `search` tool, so its gateway client needs only `search` for the search
  page.

## v1.1.0 — Search engine

### Added
- **Search page in the web app.** `/app` opens on a Search tab with links first and no AI text. Each result shows its
  Google rank beside its rank on the other engines ("Google #2 · Bing #1 · Brave #5 · Google and others agree"). It has
  time, language and SafeSearch filters, paging, shareable `#search?q=` URLs and a "Research this question" hand-off.
- **`compare_search`.** One query on Google and on the other engines, merged by page with `google_rank`, per-engine
  `ranks`, `agreement` and `rank_gap`. Google-family engines never count as "other engines". No model.
- **Google providers.** `google_search` tries the free browser route first, then optional Serper and SerpApi keys
  within daily caps that survive restarts. It has a 6-hour query cache, `prefer: free | api`, `fresh`, paging,
  `time_range`, `country` and `safe`. When every provider is out, the error says so and what to do.
- **Per-client daily limits.** Limits in `clients.json` cover total calls, calls per tool, and a per-minute override.
  Over the limit, the gateway answers 429 with `Retry-After`. Also new: `GET /v1/usage`, `RESEARCH_DEFAULT_DAILY_LIMIT`,
  room for up to 500 clients, and `gateway/bin/clients.mjs` to add, limit, list and revoke clients.
- **Per-user limits in the web app.** Users are named by a proxy header (`APP_USER_HEADER`), or counted per IP with
  `APP_PUBLIC=true`. There are separate daily counts for searches and research jobs, and `GET /api/usage`.
- `docs/SEARCH.md`.

### Changed
- **Google results are organic only.** A tested parser leaves out the AI Overview, ads, People also ask and other
  answer boxes, and reports what it dropped in `left_out`. The browser's own extractor skips them too.
- **Real destination URLs.** Google's `/url?q=` and `/imgres` links are decoded without a request, `/goto` tokens are
  resolved once and remembered, and ad clicks are dropped. Tracking parameters and `#:~:text=` fragments are removed;
  the original link is kept as `google_url`.
- **The browser route waits for its pacing slot** (up to 25 s) instead of failing straight away, and passes paging and
  filters to the browser service. The browser service returns the page HTML for the gateway's parser.
- Results from different engines are matched by page (http/https, `www.`, trailing slash and tracking ignored).

### Notes
- Deploying needs the updated camoufox-reader image (for paging and filters; without it, page 2 and time filters fall
  through to an API key) and three new grants for the web app's gateway client (`docs/SEARCH.md`).

## v1.0.0 — Ship it

### Added
- **Release images.** A `release` workflow runs on every v1+ tag and builds each service once (gateway, app,
  crawlee for amd64 and arm64; nli-scorer and camoufox-reader for amd64). The images go to GHCR with an SPDX SBOM
  and max-mode SLSA provenance. A Sigstore attestation is added once the repository is public.
- **Deploy without building.** Compose images are versioned with `EVIDENCE_VERSION`, so upgrading or rolling back
  is `docker compose pull && docker compose up -d --no-build` (`docs/DEPLOY.md`).
- **`scripts/release-train.sh`.** Merges the stacked release PRs in order and publishes one GitHub Release per
  version with its CHANGELOG notes. Read-only check by default, resumable, stops at the first problem, deletes
  nothing.
- **`--through vX.Y.Z`** on the release train stops after one version, so releases can ship one at a time.
- **`scripts/release-notes.sh`.** Prints the CHANGELOG section for a version. A CI job checks that every version has
  notes.

### Fixed
- The camoufox-reader image build no longer fails when GitHub's unauthenticated API rate limit is hit during
  `camoufox fetch`. An optional build secret is used for that step only and is not kept in the image, and the step
  retries.

## v0.9.0 — Remote-ready

### Added
- **OAuth 2.1 for remote MCP.** The gateway can act as an OAuth resource server, following the MCP authorization
  spec, beside the existing static tokens:
  - RFC 9728 Protected Resource Metadata at `/.well-known/oauth-protected-resource/mcp`;
  - RFC 6750 `WWW-Authenticate` challenges with `resource_metadata`, `invalid_token` and `insufficient_scope`;
  - JWT access tokens (RFC 9068) verified with `node:crypto` against the issuer's JWKS (RS256, PS256, ES256, EdDSA;
    `none` and HMAC refused), with key discovery and rotation;
  - audience binding (RFC 8707) and `iss`, `exp`, `nbf`, `iat` and `sub` checks;
  - scopes mapped to tool grants, and a stable opaque client id per subject so jobs stay isolated.
  - Off unless `RESEARCH_OAUTH_ISSUER` is set. No new dependencies. Guide: `docs/REMOTE-MCP.md`.
- **Tracing profile.** `docker compose --profile observability` adds Jaeger v2, which receives the gateway's
  metadata-only OTLP spans. The UI is on 127.0.0.1:16686.

## v0.8.0 — Watch and archive

### Added
- **Raw-bytes WARC.** Research jobs now save the exact HTTP response, as a WARC `response` record with status and
  allow-listed headers, next to the cleaned text the agent read. The SHA-256 of the raw bytes is stored in the
  evidence record, and `verify_citation` checks it (`raw_ok`). Cookies and other headers outside the allow-list
  are never stored. Plain HTTP reads only; browser-rendered pages keep the text-only capture.
- **`page_changes`** (change tracking). It re-reads one source of a research job and compares it with the saved
  snapshot paragraph by paragraph. It returns `unchanged`, `changed` (with similarity, added and removed paragraphs),
  `page_gone`, `blocked_now` or `unreachable_now`. Reflowed whitespace is not counted as a change. A truncated
  snapshot is compared only with the same leading window. Deterministic, no model.
- **`map_site`.** Lists a site's pages through the self-hosted Firecrawl `/v1/map`, optionally ranked by a search
  phrase. Results are limited to the same hostname, de-duplicated, and stripped of fragments and credentials. It has
  the same quota, cooldown and concurrency limits as Firecrawl reads, and private targets are refused.
- `read_page` accepts `include_raw` (base64, ≤ 2 MB). This is what the WARC capture uses.

## v0.7.0 — Primary sources first

### Added
- **Source typing.** Each source in a research report is labelled `primary`, `reference`, `secondary`, `low_value`
  or `unknown`, together with the reason. The rules are deterministic and need no model or network.
  - `primary`: government and intergovernmental domains, standards bodies, official project and runtime docs, and
    the site of an organisation named in the question.
- **Primary sources are read first.** Within the page budget, research jobs read primary pages, then reference,
  unclassified, secondary and low-value pages, keeping search-rank interleaving within each type. Set
  `RESEARCH_SOURCE_PREFERENCE=off` to keep plain rank order.
- **The synthesis prompt prefers primary sources.** The model is told to cite a primary source whenever one supports
  the claim.
- **`source_quality` in every report** gives citations by source type and the primary share. The Markdown export and
  the web app show it.

Why: in benchmark Run 0 the system answered NIST SP 800-63B-4 correctly but cited a blog for every claim, although
the NIST document had been read. See `docs/EVALS.md`.

## v0.6.0 — Crawl whole sites

### Added
- **Crawlee crawler service** (`services/crawlee`, compose profile `crawl`). Bounded CheerioCrawler behind a bearer
  token: `page`, `crawl` (same-host links, depth ≤ 3) and `sitemap` modes; ≤ 300 pages, ≤ 5 concurrent, 150 s, one
  crawl at a time. Every start, followed and post-redirect URL goes through the SSRF guard; robots.txt is respected
  and skipped pages are reported, not silent.
- **`crawl_site`**: title, description, schema.org product data, page text and any CSS fields you name, for many
  pages of one site. Static HTML and no model, so it is fast and free; `read_page` stays the tool for single or
  JavaScript-heavy pages.
- **`crawl_inventory`**: normalised vehicle listings (VIN, year, make, model, trim, price, mileage, colour, status,
  photos) from JSON-LD, then microdata, then selectors. Each field records which layer found it, missing required
  fields are listed (candidates for an LLM pass or "extractor drift"), and VIN check digits are validated.
- The tools are offered only when `CRAWLEE_URL` is set; otherwise they are not registered and calls return
  `crawler_disabled`. `research_status` reports `crawler.enabled`.
- CI: crawler service and gateway-client contract tests; the image build runs the service tests.

## v0.5.0 — Deeper research

### Added
- **Research depth** (`research_start depth: 1–3`, default 2). Each follow-up round searches the gaps the draft names
  (new queries only), reads within the remaining budget and re-synthesizes. It stops early when nothing new turns up.
- **Plan preview in the web app.** See the queries the planner will run before starting, and pick the depth.

### Changed
- **Toolchain brought current.** CI actions: `setup-node` v7, `upload-artifact` v7, `setup-buildx-action` v4,
  `gitleaks-action` v3. Dependencies: `@modelcontextprotocol/node` 2.1.2, `node-html-parser` 9.0.7, `playwright-core`
  1.65.1 (browser checks run on the matching Chromium). No behavior change; the full suite and browser checks pass.

### Fixed
- **Flaky spacing test.** The shared request-spacing test now checks the start times the service records itself,
  so CI scheduler jitter no longer fails it. The check is stricter than before (35 ms interval, at most 1 ms early)
  and still fails if spacing is removed.

## v0.4.0 — Portable proof

### Added
- **Signed evidence packages.** `research_export format=package` produces one deterministic ustar archive: the
  report, every evidence record and WARC capture, the signer's public key and an Ed25519-signed SHA-256 manifest.
  Without `RESEARCH_SIGNING_KEY_FILE` the export is refused; there are no unsigned packages.
- **`gateway/bin/verify-package.mjs` reads the `.tar` directly** (or an extracted folder). It checks the signature,
  every hash, missing and unlisted files and the WARC digests, and prints the signer fingerprint.
- **Web app:** a "Signed package" download next to the other exports.
- **Dependency-free tar writer and reader** (`src/citations/tar.mjs`). They reject unsafe paths, links and bad
  checksums.

## v0.3.0 — Measured

### Added
- **`docs/EVALS.md` Run 0.** A 5-question smoke run of the live system through the benchmark kit. It reports
  completion, key completeness, uncited claims, honest "not found", trap hits and wall time, with the raw reports in
  `bench/runs/run0/`. The losses are listed first: secondary sources cited over primary ones, and noisy search
  results.

### Fixed
- The benchmark adapter now maps `research_report` job states (`completed`, then `ok`). Before, every job scored as
  incomplete.
- The scorer's "not found" detector accepts "cannot be determined" and similar phrasings. This change was made after
  Run 0 and is disclosed there.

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
- **Tavily client interop check** (`gateway/test/interop/`): the official `tavily-python` and `langchain-tavily`
  clients call `POST /search` in CI with only the base URL and key changed.
- **Release gate** (`scripts/release-check.mjs`, CI job `release-check`): Node 24, one version across the CHANGELOG and
  packages, required docs, every Markdown link, verified default engines, no private details, the README test count
  and a full suite run with nothing failing or skipped.
- **`docs/CONTRIBUTIONS.md`**, plus README sections on limitations and on authorship and AI assistance.

### Fixed (found by running the live stack)
- **Report synthesis with reasoning models.** Every research job's report failed with HTTP 400, because these models
  reject `temperature` other than 1. Synthesis now omits it and raises the completion cap, since reasoning tokens
  count against that cap.
- **Query planner:**
  - A small local model returned two JSON objects back to back, and the planner rejected the plan. It now takes the
    first complete object that has queries.
  - The paid fallback sent `temperature` and `max_tokens`, which reasoning models reject. Both are now handled.
- **Job ownership in the web app.** A job owned by another client is a 404, not a gateway error.
- **Version reporting.** `/healthz`, `research_status` and the MCP server info read the version from
  `gateway/package.json`; they reported a fixed 0.1.0.
- **WARC capture on full disks.** The free-space guard is configurable with `RESEARCH_WARC_MIN_FREE` (default 0.15, 0
  turns it off), and the tests no longer depend on the test machine's free disk.
- **Worked example from a fresh clone.** The PEP 779 capture is committed, so the README's offline verify command works.
- Node 24 is pinned with `.nvmrc`.

## Initial import — 2026-11-07 (not released)
The code the releases build on:
- routed, fused search with browser routes for Google and DuckDuckGo;
- an SSRF-safe reading ladder;
- research jobs with exact-quote citations and WARC capture;
- `verify_citation` with drift and NLI support;
- 18 MCP tools;
- the benchmark kit.
