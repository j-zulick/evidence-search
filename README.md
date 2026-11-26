# Evidence Search

[![ci](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml/badge.svg)](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-Apache--2.0-blue)
![node](https://img.shields.io/badge/node-24-green)
![MCP](https://img.shields.io/badge/MCP-31%20tools-purple)

**A self-hosted research engine whose citations can be re-checked later.**
Search finds candidates; scraping produces evidence.

## TL;DR

- **What:** a self-hosted research engine. Ask a question; every claim in the answer links to the exact quote in a
  saved, SHA-256-hashed WARC copy of the source, so anyone can re-check it later, even offline.
- **Why it's different:** no paid search API by default; quotes are matched character for character;
  `verify_citation` reports whether the page has changed since; an NLI model scores whether the quote actually
  supports the claim.
- **Who it's for:** researchers and analysts, SEO/GEO and content teams who need claims they can defend, and builders
  of AI agents who want search, reading and citation checks as MCP tools or a Tavily-compatible API.
- **New in v1.7:** the crawler is crawlee-server 2.0, with optional Firecrawl rendering for JavaScript-built pages.
- **v1.6:** company and role research (`research_profile_search` profile `company`: Wikidata facts and SEC
  filings; profile `roles`: open roles from Greenhouse, Lever and Ashby boards), self-service sign-up for hosted
  deployments ([docs/SIGNUP.md](docs/SIGNUP.md)), a published signer fingerprint for evidence packages, and the
  Run 1 benchmark kit (frozen captures, LLM judge, hand-grade agreement).
- **v1.5:** search visibility for SEO/GEO work. `serp_features` splits Google results into traditional pages and
  AI Overview pages, shows which sources the AI Overview cited, and who owns the snippet and People Also Ask answers;
  the GEO tracker follows ranks and AI Overview citation share for a site and its competitors over time
  ([docs/GEO.md](docs/GEO.md)). v1.4 added Google-grounded answers and v1.3 any model through OpenRouter.
- **Try it in a minute:** `node app/demo/replay-gateway.mjs` replays a real research job in the web app with no keys
  and no network. The full stack is one `docker compose up` ([Quick start](#quick-start)).
- **Proof:** 473 gateway tests, a 50-case SSRF suite against the live stack, and a real, unedited example with its
  capture ([A real run](#a-real-run)). Limits are listed in [Limitations](#limitations).

![Asking a question, watching sources get read, then re-checking a citation against the live page](docs/media/demo.gif)

Most open-source "deep research" agents send queries to a paid search API by default and hand back a report whose
citations are just URLs. When the page changes or disappears, nobody can tell whether the quote was ever there.
Evidence Search runs its own search and reading stack, and every claim in a report points at a stored, hashed
capture of the exact text that supports it. Those captures can be verified again weeks later, by the author or by
someone else, and offline.

- **A search engine for people and AI tools.** The web app opens on a plain results page: links first, no AI overview,
  no ads. `compare_search` puts each result's Google rank next to its rank on Bing, Brave and the other engines.
- **Google, done carefully.** Organic results only (the AI Overview, ads and answer boxes are left out by a tested
  parser), Google's redirect links turned into the real destination with tracking removed, and the original Google
  link kept for provenance. A free private-browser route comes first; optional Serper or SerpApi keys add volume
  within daily caps you set ([docs/SEARCH.md](docs/SEARCH.md)).
- **Free by default.** No paid search API needed. SearXNG, browser-based Google and DuckDuckGo routes, and a local LLM.
  A paid model, or any model through OpenRouter, is one setting away (`MODEL_MODE=paid` or `openrouter`).
- **Exact-quote citations.** Every claim cites a passage that is matched character-for-character in the stored text.
  The text is SHA-256 hashed and saved as a standard WARC/1.1 record.
- **Re-verifiable.** `verify_citation` re-reads the live page and reports what changed: `unchanged`,
  `changed_quote_present`, `quote_removed`, `page_gone`, `blocked_now`, and more. It also scores whether the passage
  really supports the claim, using an NLI model, with an optional local-LLM tie-break.
- **Portable proof.** `research_export format=package` produces one `.tar`: the report, every evidence record and
  WARC capture, and an Ed25519-signed SHA-256 manifest. Anyone can verify it offline with no dependencies:
  `node gateway/bin/verify-package.mjs report.tar publisher.pub.pem`. One edited byte, missing file or extra file fails.
- **A web app to watch it work.** Live progress, every citation shown as the exact quote, and a **Re-check live**
  button that runs the integrity, drift and support checks on that citation and shows the result as badges.
- **MCP-native, remote-ready.** Claude, ChatGPT, Cursor or any MCP client can call the same 31 tools (or only the five simple ones). Remote clients can
  sign in with **OAuth 2.1**: the gateway is a resource server with RFC 9728 metadata, verifies JWT access tokens
  against your identity provider, and maps scopes to tool grants ([docs/REMOTE-MCP.md](docs/REMOTE-MCP.md)).
  Plain HTTP works too, and a Tavily-compatible `POST /search` lets existing agent frameworks use it as a
  search backend. CI checks it with the official `tavily-python` and `langchain-tavily` clients.
- **Built to be exposed safely.** Per-client tokens or OAuth scopes, and per-tool grants. SSRF protection on every
  hop, including browser redirects and sub-resources. Read-only, capability-dropped containers. Logs and
  OpenTelemetry traces are metadata-only (compose profile `observability` adds Jaeger).

## Start here: five tools

| Tool | What it does |
|---|---|
| `search` | Google and the open web in one list (or either alone). Links only: no AI Overview, no ads. Filters for time, site, excluded sites and file type. |
| `read` | Clean text of any page, PDF or image, saved as evidence. |
| `research` | A cited answer: every claim quotes a saved page. Waits for the answer, or gives a job id to collect it later. |
| `verify` | Is the quote still on the saved and live page, and does it support the claim? |
| `status` | What's working right now. |

Search both, read the best pages, then research and verify. Connecting Claude, Cursor or n8n takes one line ([docs/SIMPLE.md](docs/SIMPLE.md)). The other 23 tools stay available for detailed work.

<img src="docs/media/search-light.png" width="720" alt="The search page: links first, each result with its Google rank beside its Bing and Brave ranks and whether they agree">

## How it works

```mermaid
flowchart LR
  U[Web app] -->|server-side token| G
  C[MCP / HTTP / Tavily client] -->|bearer token, tool grants| G[Gateway]
  G --> R{Engine router}
  R -->|intent routing, RRF fusion| S[SearXNG: Brave, Bing, YaCy, ...]
  R -->|rate-limited, CAPTCHA-aware| B[Camoufox: Google, DuckDuckGo]
  R --> P[Profiles: OpenAlex, Semantic Scholar, GitHub]
  G --> L{Reading ladder}
  L --> N[Native fetch<br/>DNS-pinned, SSRF-guarded]
  L --> F[Firecrawl, optional]
  L --> CR[Camoufox render]
  G --> CW[Crawlee crawler, optional<br/>many pages of one site, no AI]
  G --> J[Research jobs<br/>plan, search, read, synthesize]
  J --> E[(Evidence store<br/>hashes + WARC)]
  E --> V[verify_citation<br/>drift + NLI support]
  E --> W[Wayback copy, opt-in]
  E --> K[Signed package export<br/>verify offline]
```

A research job plans 1–5 queries (previewable in the web app) and searches several engines. With `depth` 2–3 it runs
follow-up rounds on the gaps its draft identifies. It reads the best sources through the reading
ladder and saves each read as evidence. Then the model drafts findings that cite exact quotes. Every quote is located
character-for-character in the stored text: quotes that aren't found are rejected, and a finding left without a valid
citation is reported as `unsupported`, never as a finding.
[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) has the details.

## A real run

[`docs/examples/pep-779`](docs/examples/pep-779) is a job from the live deployment, unedited: *"What did PEP 779
change about free-threaded Python in 3.14, and is the GIL-free build still optional?"* It took 32 s, read 8 pages, and
produced 4 findings, every quote verified and none unsupported. The report also flagged a blog headline ("The GIL Is
Officially Gone") as contradicting the PEP. The WARC capture of the PEP ships with it, so the quote can be checked
offline:

```bash
node gateway/bin/verify-warc.mjs docs/examples/pep-779/warc/S1.warc.gz --quote "Phase II would make the free-threaded build officially supported but still optional, and phase III would make the free-threaded build the default."
# digests: all valid · quote found at UTF-16 offset 1543 · WARC OK
```

<img src="docs/media/citation-light.png" alt="A finding with its exact quotes and the badges from a live re-check: snapshot intact, quote at saved position, live page unchanged, support score" width="760">

## Quick start

```bash
bash scripts/setup.sh me                       # creates deploy/.env + deploy/clients.json, prints your token once
docker compose -f deploy/compose.yaml up -d --build      # or use released images: docs/DEPLOY.md
# research jobs need a model:  --profile local-llm  (put a GGUF model at deploy/models/model.gguf)
#                              or set MODEL_MODE=free-tier / paid / openrouter in deploy/.env
# optional:                    --profile nli        (semantic citation support, ~1 GB RAM)
# web app:                     http://127.0.0.1:8792/   (deploy/app/nginx-location.conf puts it behind a login)
```

Try the web app without a gateway or any keys: `node app/demo/replay-gateway.mjs` serves the real example job above.

Call a tool over HTTP:

```bash
curl -s http://127.0.0.1:8788/v1/call -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"research_search","arguments":{"query":"python 3.14 free threading","engines":["google","brave"]}}'
```

Or add `http://127.0.0.1:8788/mcp`, with the same bearer token, as an MCP server in your client.

Code that already uses Tavily only needs a new base URL, with the gateway token as its API key:

```python
from langchain_tavily import TavilySearch
from langchain_tavily._utilities import TavilySearchAPIWrapper

search = TavilySearch(max_results=5, api_wrapper=TavilySearchAPIWrapper(
    tavily_api_key=TOKEN, api_base_url="http://127.0.0.1:8788"))
```

## Tools

| Group | Tools |
|---|---|
| Simple (start here) | `search`, `read`, `research`, `verify`, `status` |
| Search | `research_search` (routed + fused), `google_search` (organic only; browser → SERP API chain), `compare_search` (Google rank beside every other engine), `duckduckgo_search`, `research_profile_search` (papers / github / company / roles), `plan_research` |
| Read | `read_page`, `search_and_read`, `analyze_page`, `ask_saved_page`, `read_evidence`, `map_site` (list a site's pages via Firecrawl) |
| Crawl (optional, profile `crawl`) | `crawl_site` (catalogues, docs sections, listing sets), `crawl_inventory` (normalised vehicle listings with per-field provenance and VIN check digits) |
| Research jobs | `research_start`, `research_progress`, `research_cancel`, `research_report`, `research_export` |
| Evidence | `verify_citation`, `page_changes` (paragraph diff of a saved source against the live page), `research_archive` (Wayback, opt-in) |
| Ops | `research_status` (engine health, cooldowns, Google providers and budgets, model mode, capabilities) |
| Search visibility (v1.5) | `serp_features` (AI Overview citations, PAA, snippet and other SERP blocks as data; traditional vs AI Overview segments), `geo_track_run`, `geo_report` (ranks, share of voice and AI Overview citation share over time) |
| Web app only, not MCP (v1.4) | `grounded_answer` (Gemini with Grounding with Google Search, shown verbatim; see [docs/GROUNDING.md](docs/GROUNDING.md)) |

Every client has its own token, tool list and optional daily limits (`gateway/bin/clients.mjs`); `GET /v1/usage` shows a
client its usage. Hosted deployments can let people sign up for a token themselves, by invite or openly
([docs/SIGNUP.md](docs/SIGNUP.md)).

## What's measured

| Check | Result |
|---|---|
| Gateway test suite (unit + integration, incl. a 98-case route × client × tool authorization matrix and 20 WARC / citation / signed-package cases) | 473 / 473 |
| Web app: server tests, plus browser checks (axe WCAG 2.1 AA in light and dark, keyboard order, XSS, 390 px layout, live re-check) | 9 / 9 and 16 / 16 |
| SSRF suite against the live stack: 50 attack cases (private/metadata IPs, IPv6 forms, redirects, meta refresh, JS navigation, sub-resources, DNS rebinding) across the gateway, Camoufox, Byparr and Firecrawl | 0 content leaks, 0 blind hits |
| Citation durability: live re-check of every citation in a saved report | 15 / 15 still live |
| Encrypted backup, then restore into isolated network-less containers (jobs DB, evidence, WARC, search index) | restore drill passes; a restored gateway serves a saved passage |
| Browser address policy (private, link-local, metadata, NAT64, IPv4-mapped IPv6, non-web ports) | 26 / 26 |
| NLI support scorer on 48 hand-labeled claim/passage pairs | 97.9 % accuracy, **0 false "supported"** |
| NLI on 300 VitaminC pairs (harder, out of domain) | 67 % (about 5 % false support), so it is used as a signal and never as a verdict on its own |
| Tavily-compatible API with the official clients (`tavily-python` 0.8.5, `langchain-tavily` 0.2.18) | search, domain filters and raw content round-trip unchanged |
| Crawlee crawler on a fixture dealer site (JSON-LD, microdata and plain-HTML listings; sold, call-for-price, missing VIN, duplicate, robots-disallowed and off-site links) | 108 / 108 fields correct, 12 / 12 tests |
| Live Google route (resolves Google's opaque `/goto` links inside the browser) | real destination URLs, about 20 s per query by design |
| Google results page parser on a fixture with an AI Overview, top/bottom/in-results ads, People also ask and sitelinks | organic results only, in order; each left-out block counted |
| Web app search page (axe WCAG 2.1 AA in light and dark, keyboard, 390 px, rank badges, paging) | all browser checks pass |

A benchmark kit against GPT Researcher, Open Deep Research, dzhng/deep-research and STORM is in [`bench/`](bench/).
It has 15 questions with checked answer keys, adversarial pages (prompt injection, SEO spam, a fake PEP), a
deterministic scorer, and a fault-injection proxy. [docs/EVALS.md](docs/EVALS.md) has Run 0, a 5-question smoke
run of this system alone: 5/5 completed, 0 uncited claims, an honest "not found" on the unanswerable question, and
the losses. It cites secondary sources when primary ones exist, and search returns noise.

## Repository layout

```
gateway/                 Node 24 MCP/HTTP service (src/, test/, bin/verify-warc.mjs, bin/verify-package.mjs)
app/                     web UI: dependency-free server + static client, replay demo, browser checks
services/camoufox-reader Python: stealth Firefox for rendering and browser-only search routes
services/nli-scorer      Python: CPU NLI cross-encoder for citation support (DeBERTa-v3, MIT)
services/crawlee         Node: bounded Crawlee (Cheerio) crawler behind a token-protected API
bench/                   benchmark questions, corpus, scorer, adapters, fault-injection proxy
ops/monitor/             engine-health and citation-rot monitors (cron-friendly, exit 2 on alert)
deploy/                  compose.yaml, SearXNG settings, .env.example, nginx snippet for the app
docs/                    architecture, evidence format, design decisions, examples/, media/
```

## Design decisions

The one-page story (problem, decisions, what broke in production, results) is
[docs/CASE-STUDY.md](docs/CASE-STUDY.md). The reasoning behind each choice is in
[docs/DESIGN-DECISIONS.md](docs/DESIGN-DECISIONS.md):

- why the agent runs its own search stack instead of a search API;
- why citations are exact quotes plus WARC instead of URLs;
- why browser routes are rate-limited instead of scaled out;
- why NLI is never the final judge.

## Limitations

- **Free Google is slow on purpose.** The browser route allows about one query every 20 s (100 a day by default) and can
  still be challenged with a CAPTCHA; it waits for its slot, repeats are cached, and with a SERP API key the overflow
  goes to the API instead. Without a key, high-volume Google search is not possible.
- **Google's markup changes.** The parser leaves out the AI Overview, ads and answer boxes by their containers and labels;
  a Google redesign can need a parser update (the fixture tests and the live check in docs/SEARCH.md catch it).
- **Google's Custom Search JSON API ends on 1 January 2027.** It is not used here; if your SearXNG enables its
  `google cse` engine, that engine stops working then.
- **Support scores are a signal, not a verdict.** The NLI scorer is 97.9 % accurate on the hand-labeled set but 67 % on
  the harder VitaminC pairs, so a low score asks for a human look rather than rejecting a claim.
- **Small local models write short reports.** With a ~2B model and a 4k context, synthesis input is capped at about
  9,200 characters. A larger local model or `MODEL_MODE=paid` gives fuller reports.
- **The Tavily API covers search, not answers.** `include_answer` and `include_images` are reported as unsupported
  instead of being faked.
- **Lite stack trade-offs.** Without the browser container there is no free Google route (add a SERP API key), and
  `research` needs a model endpoint.
- **Shared, not hosted.** Per-client and per-user daily limits make it safe to share with a team or a small public demo,
  but there is no sign-up, billing or admin web UI; clients are managed with a script.
- **SERP features need a SERP API key for citations.** Without SerpApi (or Serper), `serp_features` can only say which
  blocks Google showed, not what the AI Overview cited. Each look is a billed query, and AI Overviews vary, so rates
  from a few looks are estimates.
- **Grounded answers are shown, not verified.** The Google-grounded panel is Gemini's answer as returned. The Gemini
  API terms forbid crawling, storing or analyzing grounded results, so its sources are not checked the way the
  Evidence Search report's are, and it is not available to MCP clients.
- **Measured alone so far.** Run 0 covers this system only, on 5 questions. Head-to-head runs against other research
  agents are not part of this release.

## Status

v1.2. It runs privately on a few small DigitalOcean droplets, serves MCP clients over HTTPS, and the web app runs
behind a login. Each release publishes ready-built, multi-arch images with SBOM and provenance, and deploying is a
`docker compose pull` ([docs/DEPLOY.md](docs/DEPLOY.md)). See [CHANGELOG.md](CHANGELOG.md).

Roadmap: publish benchmark Run 1 (the kit is in `bench/run1/`), and more domain profiles.

## My role and AI assistance

Built and operated by [Joseph Zulick](https://github.com/j-zulick): scope, architecture, production operations and
the review of every change. Much of the code and documentation was drafted with an AI coding assistant under that
review, and those commits are marked with a `Co-Authored-By:` trailer. Details are in
[docs/CONTRIBUTIONS.md](docs/CONTRIBUTIONS.md).

## License

Apache-2.0. Third-party services the stack talks to (SearXNG, Firecrawl, Camoufox, llama.cpp) keep their own
licenses and run as separate containers. See [NOTICE](NOTICE).
