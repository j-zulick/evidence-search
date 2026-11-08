# Evidence Search

[![ci](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml/badge.svg)](https://github.com/j-zulick/evidence-search/actions/workflows/ci.yml)
![license](https://img.shields.io/badge/license-Apache--2.0-blue)
![node](https://img.shields.io/badge/node-24-green)
![MCP](https://img.shields.io/badge/MCP-18%20tools-purple)

**A self-hosted research engine whose citations can be re-checked later.**
Search finds candidates; scraping produces evidence.

![Asking a question, watching sources get read, then re-checking a citation against the live page](docs/media/demo.gif)

Most open-source "deep research" agents send queries to a paid search API by default and hand back a report whose
citations are just URLs. When the page changes or disappears, nobody can tell whether the quote was ever there.
Evidence Search runs its own search and reading stack, and every claim in a report points at a stored, hashed
capture of the exact text that supports it. Those captures can be verified again weeks later, by the author or by
someone else, and offline.

- **Free by default.** No paid search API. SearXNG, browser-based Google and DuckDuckGo routes, and a local LLM.
  A paid model is one setting away (`MODEL_MODE=paid`).
- **Exact-quote citations.** Every claim cites a passage that is matched character-for-character in the stored text.
  The text is SHA-256 hashed and saved as a standard WARC/1.1 record.
- **Re-verifiable.** `verify_citation` re-reads the live page and reports what changed: `unchanged`,
  `changed_quote_present`, `quote_removed`, `page_gone`, `blocked_now`, and more. It also scores whether the passage
  really supports the claim, using an NLI model, with an optional local-LLM tie-break.
- **Portable proof.** A signing library and a dependency-free offline verifier for evidence packages (Ed25519 +
  hash manifest + WARC files): `node gateway/bin/verify-package.mjs <dir> <public-key.pem>`. Wiring it into
  `research_export` is the next step.
- **A web app to watch it work.** Live progress, every citation shown as the exact quote, and a **Re-check live**
  button that runs the integrity, drift and support checks on that citation and shows the result as badges.
- **MCP-native.** Claude, ChatGPT, Cursor or any MCP client can call the same 18 tools. Plain HTTP works too, and a
  Tavily-compatible `POST /search` lets existing agent frameworks use it as a drop-in search backend.
- **Built to be exposed safely.** Per-client tokens and tool grants. SSRF protection on every hop, including browser
  redirects and sub-resources. Read-only, capability-dropped containers. Logs and traces are metadata-only.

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
  G --> J[Research jobs<br/>plan, search, read, synthesize]
  J --> E[(Evidence store<br/>hashes + WARC)]
  E --> V[verify_citation<br/>drift + NLI support]
  E --> W[Wayback copy, opt-in]
  E -.-> K[Signed packages<br/>next release]
```

A research job plans 1–5 queries and searches several engines. It reads the best sources through the reading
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
docker compose -f deploy/compose.yaml up -d --build
# research jobs need a model:  --profile local-llm  (put a GGUF model at deploy/models/model.gguf)
#                              or set MODEL_MODE=free-tier / paid in deploy/.env
# optional:                    --profile nli        (semantic citation support, ~1 GB RAM)
# web app:                     http://127.0.0.1:8792/   (deploy/app/nginx-location.conf puts it behind a login)
```

Try the web app without a gateway or any keys: `node app/demo/replay-gateway.mjs` serves the real example job above.

Call a tool over HTTP:

```bash
curl -s http://127.0.0.1:8788/v1/call -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"research_search","arguments":{"query":"python 3.14 free threading","engines":["google","brave"]}}'
```

Or add `http://127.0.0.1:8788/mcp`, with the same bearer token, as an MCP server in your client. Code that already
uses Tavily can point at `http://127.0.0.1:8788/search` with the same token as its API key.

## Tools

| Group | Tools |
|---|---|
| Search | `research_search` (routed + fused), `google_search`, `duckduckgo_search`, `research_profile_search` (papers / github), `plan_research` |
| Read | `read_page`, `search_and_read`, `analyze_page`, `ask_saved_page`, `read_evidence` |
| Research jobs | `research_start`, `research_progress`, `research_cancel`, `research_report`, `research_export` |
| Evidence | `verify_citation`, `research_archive` (Wayback, opt-in) |
| Ops | `research_status` (engine health, cooldowns, model mode, capabilities) |

## What's measured

| Check | Result |
|---|---|
| Gateway test suite (unit + integration, incl. a 98-case route × client × tool authorization matrix and 17 WARC / citation / signed-package cases) | 321 / 321 |
| Web app: server tests, plus browser checks (axe WCAG 2.1 AA in light and dark, keyboard order, XSS, 390 px layout, live re-check) | 8 / 8 and 14 / 14 |
| SSRF suite against the live stack: 50 attack cases (private/metadata IPs, IPv6 forms, redirects, meta refresh, JS navigation, sub-resources, DNS rebinding) across the gateway, Camoufox, Byparr and Firecrawl | 0 content leaks, 0 blind hits |
| Citation durability: live re-check of every citation in a saved report | 15 / 15 still live |
| Encrypted backup, then restore into isolated network-less containers (jobs DB, evidence, WARC, search index) | restore drill passes; a restored gateway serves a saved passage |
| Browser address policy (private, link-local, metadata, NAT64, IPv4-mapped IPv6, non-web ports) | 26 / 26 |
| NLI support scorer on 48 hand-labeled claim/passage pairs | 97.9 % accuracy, **0 false "supported"** |
| NLI on 300 VitaminC pairs (harder, out of domain) | 67 % (about 5 % false support), so it is used as a signal and never as a verdict on its own |
| Live Google route (resolves Google's opaque `/goto` links inside the browser) | real destination URLs, about 20 s per query by design |

A benchmark kit against GPT Researcher, Open Deep Research, dzhng/deep-research and STORM is in [`bench/`](bench/).
It has 15 questions with checked answer keys, adversarial pages (prompt injection, SEO spam, a fake PEP), a
deterministic scorer, and a fault-injection proxy. Results will be published in `docs/EVALS.md` with the losses
included.

## Repository layout

```
gateway/                 Node 24 MCP/HTTP service (src/, test/, bin/verify-warc.mjs, bin/verify-package.mjs)
app/                     web UI: dependency-free server + static client, replay demo, browser checks
services/camoufox-reader Python: stealth Firefox for rendering and browser-only search routes
services/nli-scorer      Python: CPU NLI cross-encoder for citation support (DeBERTa-v3, MIT)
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

## Status

v0.2. It runs privately on a few small DigitalOcean droplets, serves MCP clients over HTTPS, and the web app runs
behind a login. See [CHANGELOG.md](CHANGELOG.md).
Roadmap: hosted multi-user mode (OAuth for MCP, per-user quotas), domain profiles (vehicle listings, company and role
research), and the published benchmark.

## Author

Built and operated by [Joseph Zulick](https://github.com/j-zulick).

## License

Apache-2.0. Third-party services the stack talks to (SearXNG, Firecrawl, Camoufox, llama.cpp) keep their own
licenses and run as separate containers. See [NOTICE](NOTICE).
